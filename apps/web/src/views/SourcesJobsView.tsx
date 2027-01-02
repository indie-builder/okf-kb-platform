import { publicationState } from "@okf-kb/shared";
import {
  queryOptions,
  useIsFetching,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  deleteSource,
  getApiConnectionScope,
  ingestUrlSource,
  triggerCompile,
  uploadSourceFile,
} from "@/api";
import {
  PageHeader,
  PageLoading,
  PageSettingBody,
  PageShell,
  PageState,
  PageToolbar,
} from "@/components/layout/PageShell";
import { KbFactSweepDialog } from "@/components/quality/KbFactSweepDialog";
import { KbFaqManager } from "@/components/quality/KbFaqManager";
import { KbFeedbackQueue } from "@/components/quality/KbFeedbackQueue";
import { KbLintHealth } from "@/components/quality/KbLintHealth";
import { KbOkfMigrationPanel } from "@/components/quality/KbOkfMigrationPanel";
import { KbPatternFederationPanel } from "@/components/quality/KbPatternFederationPanel";
import { KbProposalQueue } from "@/components/quality/KbProposalQueue";
import * as Ch from "@/components/SourceChunkDrawer";
import * as H from "@/components/sync/sync-helpers";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Prog from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tbl from "@/components/ui/table";
import { usePermissions } from "@/lib/auth-context";
import {
  invalidateKbData,
  isTerminalAccessError,
  kbClaimsQuery,
  kbJobQuery,
  kbJobsQuery,
  kbLatestJobHeadQuery,
  kbPagesQuery,
  kbRawFilesQuery,
  kbSourcesQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import { KB_VIEW_LABELS, type KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import * as Md from "@/utils/markdown";

interface SourcesJobsViewProps {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  kbs?: T.KnowledgeBase[];
  section:
    "sources" | "jobs" | "quality" | "review" | "feedback" | "faq" | "exchange";
  children?: ReactNode;
  connectionId?: string;
  jobId?: string;
  activeJobId?: string | null;
  completedJob?: { jobIds: string[]; seq: number } | null;
  completedJobIds?: ReadonlySet<string>;
  onJobCompleted?: (jobId: string) => void;
  blockedJobs?: ReadonlyMap<string, "denied" | "not_found">;
  onBlockJob?: (jobId: string, reason: "denied" | "not_found") => void;
  onClearBlockedJobs?: (jobIds?: readonly string[]) => void;
  kbAccessDenied?: boolean;
  onRetryKbAccess?: () => void;
  onKbAccessDenied?: () => void;
  selectedProposalId?: string;
  onSelectProposalId?: (proposalId?: string, replace?: boolean) => void;
  onOpenScenarioPage?: (pagePath: string) => void;
  highlightFeedbackId?: string | null;
  onNavigateSection: (next: KbSubView, connectionId?: string) => void;
  onNavigateWiki: (path: string, openProvenance?: boolean) => void;
  onOpenProposalCountChange?: (count: number) => void;
  onBadgesChanged?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ChannelFilter =
  | "all"
  | "raw"
  | "upload"
  | "git"
  | "url"
  | "web-crawl"
  | "feishu"
  | "notion"
  | "github"
  | "gitlab"
  | "lark";

const healthLabels = {
  drift: "依据异常",
  expired: "已到期",
  draft: "草稿",
  unverified: "待核验",
  verified: "已核验",
  historical: "历史版本",
} as const;
type HealthState = keyof typeof healthLabels;
type HealthFilter = "all" | HealthState;

type HealthRow = {
  path: string;
  title: string;
  claimCount: number;
  sourceCount: number;
  issueCount: number;
  state: HealthState;
  staleAfterMs?: number;
};

const toOpts = <K extends string>(xs: ReadonlyArray<readonly [K, string]>) =>
  xs.map(([value, label]) => ({ value, label }));
const CHANNELS = toOpts<ChannelFilter>([
  ["all", "全部渠道"],
  ["raw", "知识包原文"],
  ["upload", "本地文件"],
  ["url", "网页"],
  ["web-crawl", "网页抓取"],
  ["git", "代码仓库"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["feishu", "飞书"],
  ["lark", "Lark"],
  ["notion", "Notion"],
]);
const ACTIVE_JOB = new Set<T.CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);
const EMPTY_BLOCKED_JOBS: ReadonlyMap<string, "denied" | "not_found"> =
  new Map();
const EMPTY_COMPLETED_JOB_IDS: ReadonlySet<string> = new Set();
const ACTIVE_JOB_POLL_MS = 1500;
const IDLE_JOB_POLL_MS = 15000;
const FOCUS_REFRESH_THROTTLE_MS = 2000;
const STAGES: Array<[T.CompileJobStatus, string]> = [
  ["planning", "内容规划"],
  ["generating", "文档合成"],
  ["finalizing", "图谱与索引"],
  ["complete", "发布就绪"],
];
const STAGE_KEYS = STAGES.map(([k]) => k);
const URI_PROV: Array<[string, string]> = [
  ["gitlab", "gitlab"],
  ["github", "github"],
  ["larksuite", "lark"],
  ["feishu", "feishu"],
  ["notion", "notion"],
];

const isAccessDeniedError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

const isNotFoundError = (error: unknown) =>
  error instanceof ApiClientError && error.status === 404;

const getJobHeadSig = (
  headJob: T.CompileJob | undefined,
  total: number | undefined,
) =>
  `${headJob?.id ?? ""}:${headJob?.status ?? ""}:${headJob?.updatedAt ?? ""}:${total ?? ""}`;

const toJobHeadSnapshot = (data: { jobs: T.CompileJob[]; total: number }) => ({
  jobs: data.jobs.slice(0, 1),
  pagination: {
    page: 1,
    pageSize: 1,
    total: data.total,
    totalPages: Math.max(1, data.total),
    hasNext: data.total > 1,
    hasPrev: false,
    nextCursor: null,
  },
});

const INIT = {
  drawerRaw: null as string | null,
  sig: {
    feedback: 0,
    proposal: 0,
    faq: 0,
    lint: 0,
  },
  drawerSource: null as T.DataSource | null,
  query: "",
  channel: "all" as ChannelFilter,
  health: "all" as HealthFilter,
  allHistory: false,
  factSweep: false,
};
type State = typeof INIT;
const reducer = (
  s: State,
  p: Partial<State> | ((x: State) => Partial<State>),
): State => ({ ...s, ...(typeof p === "function" ? p(s) : p) });

const C = {
  row: "cursor-pointer border-border-subtle/80 outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
  jGrid:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 px-6 py-2.5 text-[13px] transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
  jHead:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 border-b border-border-subtle bg-surface-subtle/60 px-6 py-2 text-[12px] font-medium tracking-[-0.005em] text-muted-foreground",
  mono: "whitespace-nowrap font-mono text-[12px] tabular-nums",
  monoLg: "whitespace-nowrap font-mono text-[13px] tabular-nums",
  dotRow: "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]",
  ban: "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/80 px-6 py-2.5 text-[13px] text-text-secondary",
  canvas: "mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-6 py-5",
  card: "overflow-hidden rounded-[12px] border border-border-subtle bg-surface",
  fmt: "flex h-5 min-w-8 shrink-0 items-center justify-center rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 font-mono text-[12px] font-medium tracking-[-0.01em] text-text-secondary",
};

function stageState(job: T.CompileJob, stage: T.CompileJobStatus) {
  const idx = STAGE_KEYS.indexOf(stage);
  if (job.status === "failed") {
    const t = `${job.currentStep ?? ""} ${job.message ?? ""}`.toLowerCase();
    const f: T.CompileJobStatus =
      /(finaliz|index|graph|verify)/.test(t) || job.progress >= 80
        ? "finalizing"
        : /(generat|compil)/.test(t) ||
            (job.completedPages ?? 0) > 0 ||
            job.progress >= 30
          ? "generating"
          : "planning";
    const fi = STAGE_KEYS.indexOf(f);
    return idx < fi ? "done" : idx === fi ? "failed" : "pending";
  }
  if (job.status === "complete") return "done";
  const cur = STAGE_KEYS.indexOf(job.status);
  return cur === -1
    ? idx === 0
      ? "active"
      : "pending"
    : idx < cur
      ? "done"
      : idx === cur
        ? "active"
        : "pending";
}

function getProvider(s: T.DataSource) {
  const p = s.metadata?.connectorType ?? s.config?.connectorType;
  if (typeof p === "string" && p.trim()) return p.trim().toLowerCase();
  const u = (s.uri ?? "").toLowerCase();
  return URI_PROV.find(([n]) => u.includes(n))?.[1] ?? "";
}

function matchesChannel(s: T.DataSource, f: ChannelFilter) {
  if (f === "all") return true;
  if (f === "raw") return false;
  if (f === "upload" || f === "url" || f === "git") return s.type === f;
  const p = getProvider(s);
  return f === "web-crawl"
    ? p === "web-crawl"
    : f === "notion"
      ? s.type === "notion" || p === "notion"
      : f === "feishu"
        ? p === "feishu" || (s.type === "feishu" && p !== "lark")
        : p === f;
}

function displaySourceChannel(src: T.DataSource) {
  const provider = getProvider(src);
  if (provider === "web-crawl") return "网页抓取";
  return Md.localizeSourceType(provider || src.type);
}

function buildHealthRows(
  pages: T.OkfPageSummary[],
  claims: T.KbClaimsResponse | null,
  issues: T.GroundingIssue[],
  titles: Map<string, string>,
): HealthRow[] {
  const cnt = new Map<string, number>();
  for (const i of issues) {
    const k = Md.normalizeWikiPath(i.page);
    cnt.set(k, (cnt.get(k) ?? 0) + 1);
  }
  const map = new Map<string, HealthRow>(
    pages.map((p) => {
      const k = Md.normalizeWikiPath(p.path);
      const stage = publicationState(p);
      return [
        k,
        {
          path: p.path,
          title: p.title,
          claimCount: 0,
          sourceCount: p.sources.length,
          issueCount: cnt.get(k) ?? 0,
          staleAfterMs: p.staleAfterMs,
          state: cnt.has(k)
            ? "drift"
            : stage !== "current"
              ? stage
              : p.trustTier === "human-reviewed"
                ? "verified"
                : "unverified",
        },
      ];
    }),
  );
  const entries = !claims
    ? []
    : Array.isArray(claims.pages)
      ? claims.pages.map((e) => [e.page, e] as const)
      : Object.entries(claims.pages ?? {});
  for (const [pp, entry] of entries) {
    const k = Md.normalizeWikiPath(pp);
    const list = entry.claims ?? [];
    const bases = new Set(
      list.flatMap((c) =>
        (c.evidence ?? []).map(
          (ev) => (typeof ev === "string" ? ev : ev.resource).split("#", 1)[0],
        ),
      ),
    );
    const cur = map.get(k);
    if (cur) {
      cur.claimCount = list.length;
      cur.sourceCount = Math.max(cur.sourceCount, bases.size);
    } else
      map.set(k, {
        path: pp,
        title: titles.get(k) ?? pp,
        claimCount: list.length,
        sourceCount: bases.size,
        issueCount: cnt.get(k) ?? 0,
        state: cnt.has(k) ? "drift" : "unverified",
      });
  }
  const states = Object.keys(healthLabels);
  return Array.from(map.values()).sort(
    (a, b) =>
      states.indexOf(a.state) - states.indexOf(b.state) ||
      b.issueCount - a.issueCount ||
      a.path.localeCompare(b.path),
  );
}

const SOURCE_ACCEPT =
  ".md,.markdown,.txt,.pdf,.docx,.xlsx,.pptx,.csv,.json,.html";

const formatFileSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const jobType = (t: T.CompileJob["type"]) =>
  t === "compile" ? "知识库更新" : t === "sync" ? "资料同步" : "内容质量校验";
const jobResult = (j: T.CompileJob) =>
  j.status === "complete"
    ? (j.completedPages ?? 0) > 0
      ? `已更新 ${j.completedPages} 篇`
      : "无文档变更"
    : (j.totalPages ?? 0) > 0
      ? `${j.completedPages ?? 0} / ${j.totalPages} 篇文档`
      : `${Math.round(j.progress)}%`;

const rowNav = (fn: () => void) => ({
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      fn();
    }
  },
});

const dot = (c: string) => (
  <span className={cn("size-1.5 shrink-0 rounded-full", c)} aria-hidden />
);
const dotText = (c: string, text: ReactNode, cls = "text-text-secondary") => (
  <span className={cn(C.dotRow, cls)}>
    {dot(c)}
    {text}
  </span>
);
const spin = (s = 12) => H.ic(L.Loader2, s, "shrink-0 animate-spin");
const emptyBox = (
  title: string,
  desc?: string,
  action?: ReactNode,
  cls?: string,
) => (
  <div
    className={cn(
      "flex flex-col items-center gap-2.5 px-6 py-12 text-center text-[13px] text-muted-foreground",
      cls,
    )}
  >
    <div className={desc ? "text-[15px] font-semibold text-foreground" : ""}>
      {title}
    </div>
    {desc && <p className="m-0 text-[13px]">{desc}</p>}
    {action}
  </div>
);
const b = (
  label: ReactNode,
  onClick: () => void,
  v: "default" | "outline" | "ghost" | "link" = "outline",
  sz: "xs" | "sm" = "xs",
  cls?: string,
  dis?: boolean,
) => (
  <Button
    variant={v}
    size={sz}
    className={cls}
    disabled={dis}
    onClick={onClick}
  >
    {label}
  </Button>
);
function sel<K extends string>(
  items: Array<{ value: K; label: string }>,
  value: K,
  onChange: (v: K) => void,
  label?: string,
  cls?: string,
) {
  return (
    <Sel.Select
      items={items}
      value={value}
      onValueChange={(v) => {
        const h = items.find((i) => i.value === v);
        if (h) onChange(h.value);
      }}
    >
      <Sel.SelectTrigger aria-label={label} className={cls}>
        <Sel.SelectValue />
      </Sel.SelectTrigger>
      <Sel.SelectContent>
        {items.map((i) => (
          <Sel.SelectItem key={i.value} value={i.value}>
            {i.label}
          </Sel.SelectItem>
        ))}
      </Sel.SelectContent>
    </Sel.Select>
  );
}
const tHeads = (cols: Array<[string, string?]>) => (
  <Tbl.TableHeader className="bg-surface-subtle/60">
    <Tbl.TableRow className="h-9 border-border-subtle [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent">
      {cols.map(([l, cls]) => (
        <Tbl.TableHead
          key={l}
          className={cn(
            "h-9 py-0 text-[12px] font-medium tracking-[-0.005em] text-muted-foreground",
            cls,
          )}
        >
          {l}
        </Tbl.TableHead>
      ))}
    </Tbl.TableRow>
  </Tbl.TableHeader>
);

const Td = Tbl.TableCell;

export function SourcesJobsView(p: SourcesJobsViewProps) {
  const {
    config,
    kb,
    onNavigateSection,
    section,
    onNavigateWiki: goWiki,
    onOpenProposalCountChange,
    onBadgesChanged,
    onJobCompleted,
    onBlockJob,
    onClearBlockedJobs,
    onKbAccessDenied,
    onNotify,
  } = p;
  const blockedJobs = p.blockedJobs ?? EMPTY_BLOCKED_JOBS;
  const blockedJobsRef = useRef(blockedJobs);
  blockedJobsRef.current = blockedJobs;
  const completedJobIds = p.completedJobIds ?? EMPTY_COMPLETED_JOB_IDS;
  const completedJobIdsRef = useRef(completedJobIds);
  completedJobIdsRef.current = completedJobIds;
  const queryClient = useQueryClient();
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canReadSync = hasPermission("sync:read");
  const canGovern = hasPermission("page:write");
  const canUpdateKb = hasPermission("kb:update");
  const canWriteSource = hasPermission("source:write");
  const canCompile = hasPermission("compile:run");

  const goJobs = () => onNavigateSection("jobs");

  const [s, set] = useReducer(reducer, INIT);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlType, setUrlType] = useState<"url" | "git">("url");
  const [urlValue, setUrlValue] = useState("");
  const [urlName, setUrlName] = useState("");
  const [urlSubmitting, setUrlSubmitting] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<T.DataSource | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [compiling, setCompiling] = useState(false);

  const bump = useCallback(
    (...ks: Array<keyof State["sig"]>) =>
      set((st) => {
        const sig = { ...st.sig };
        for (const k of ks) sig[k] += 1;
        return { sig };
      }),
    [],
  );

  const shellKbDenied = Boolean(p.kbAccessDenied);
  const sourcesEnabled =
    section !== "exchange" && section !== "review" && section !== "faq";
  const pagesEnabled = section !== "faq";
  const jobsEnabled =
    section !== "exchange" && section !== "review" && section !== "faq";
  const claimsEnabled = section === "quality";
  const rawFilesEnabled = section === "sources" && !p.connectionId;

  const sourcesQuery = useQuery({
    ...kbSourcesQuery(config, kb.id),
    enabled: sourcesEnabled && !shellKbDenied,
  });
  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled: pagesEnabled && !shellKbDenied,
  });
  const jobsQuery = useQuery({
    ...kbJobsQuery(config, kb.id),
    enabled: jobsEnabled && !shellKbDenied,
  });
  const claimsQuery = useQuery({
    ...kbClaimsQuery(config, kb.id),
    enabled: claimsEnabled && !shellKbDenied,
  });
  const rawFilesQuery = useQuery({
    ...kbRawFilesQuery(config, kb.id),
    enabled: rawFilesEnabled && !shellKbDenied,
  });

  const [jobsAccessDenied, setJobsAccessDenied] = useState(false);
  const handledMissingDetailIdsRef = useRef(new Set<string>());
  const reconcileNotFoundAfterRef = useRef(new Map<string, number>());
  const reconciledDeletedActivityIdsRef = useRef(new Set<string>());
  const seenJobIdsRef = useRef(new Set<string>());
  const lastPurgedByQueryRef = useRef(new Map<string, string>());
  const prevKbAccessDeniedRef = useRef(shellKbDenied);

  useEffect(() => {
    const wasDenied = prevKbAccessDeniedRef.current;
    prevKbAccessDeniedRef.current = shellKbDenied;
    if (!wasDenied || shellKbDenied) return;
    setJobsAccessDenied(false);
    if (
      isTerminalAccessError(
        queryClient.getQueryState(qk.kbLatestJobHead(config, kb.id))?.error,
      )
    ) {
      queryClient.removeQueries({
        queryKey: qk.kbLatestJobHead(config, kb.id),
        exact: true,
      });
    }
  }, [shellKbDenied, queryClient, config, kb.id]);

  useEffect(() => {
    if (!shellKbDenied) return;
    set((st) =>
      st.drawerSource !== null || st.drawerRaw !== null
        ? { drawerSource: null, drawerRaw: null }
        : {},
    );
  }, [shellKbDenied]);

  const sourcesBlocked =
    sourcesEnabled &&
    (shellKbDenied || isTerminalAccessError(sourcesQuery.error));
  const pagesBlocked =
    pagesEnabled && (shellKbDenied || isTerminalAccessError(pagesQuery.error));
  const cachedHeadState = queryClient.getQueryState(
    qk.kbLatestJobHead(config, kb.id),
  );
  const headBlocked =
    section === "jobs" &&
    isTerminalAccessError(cachedHeadState?.error) &&
    (cachedHeadState?.errorUpdatedAt ?? 0) >= jobsQuery.dataUpdatedAt;
  const jobsBlocked =
    jobsEnabled &&
    (shellKbDenied ||
      isTerminalAccessError(jobsQuery.error) ||
      headBlocked ||
      jobsAccessDenied);
  const claimsBlocked =
    claimsEnabled &&
    (shellKbDenied || isTerminalAccessError(claimsQuery.error));
  const rawFilesBlocked =
    rawFilesEnabled &&
    (shellKbDenied || isTerminalAccessError(rawFilesQuery.error));

  const sources = useMemo(
    () => (sourcesEnabled && !sourcesBlocked ? (sourcesQuery.data ?? []) : []),
    [sourcesEnabled, sourcesBlocked, sourcesQuery.data],
  );
  const pages = useMemo(
    () => (pagesEnabled && !pagesBlocked ? (pagesQuery.data ?? []) : []),
    [pagesEnabled, pagesBlocked, pagesQuery.data],
  );
  const baseJobs = useMemo(
    () => (jobsEnabled && !jobsBlocked ? (jobsQuery.data?.jobs ?? []) : []),
    [jobsEnabled, jobsBlocked, jobsQuery.data],
  );
  const claimsData =
    claimsEnabled && !claimsBlocked ? (claimsQuery.data ?? null) : null;
  const rawFiles = useMemo(
    () =>
      rawFilesEnabled && !rawFilesBlocked
        ? (rawFilesQuery.data?.files ?? [])
        : [],
    [rawFilesEnabled, rawFilesBlocked, rawFilesQuery.data],
  );

  const connScope = getApiConnectionScope(config);
  const kbScope = `${connScope}:${kb.id}`;
  const kbScopeRef = useRef(kbScope);
  const handledHeadSigRef = useRef<string | null>(null);
  const lastHeadAttemptRef = useRef<{ sig: string; updatedAt: number } | null>(
    null,
  );
  const mirroredHeadUpdatedAtRef = useRef(0);
  const lastSyncedJobsAtRef = useRef(0);
  const lastSyncedJobsCountRef = useRef(0);
  const historyInitializedScopeRef = useRef<string | null>(null);
  const refreshAllBatchRef = useRef<{
    scope: string;
    startedAt: number;
    jobsSettledAt: number | null;
    active: boolean;
  } | null>(null);
  const knownActiveIdsRef = useRef(new Set<string>());
  const notifiedTerminalIdsRef = useRef(
    new Set<string>([...(p.completedJob?.jobIds ?? []), ...completedJobIds]),
  );
  const seenTerminalIdsRef = useRef(
    new Set<string>([...(p.completedJob?.jobIds ?? []), ...completedJobIds]),
  );
  const prevCompletedSeqRef = useRef(p.completedJob?.seq ?? 0);
  useEffect(() => {
    if (kbScopeRef.current === kbScope) return;
    kbScopeRef.current = kbScope;
    set({ drawerSource: null, drawerRaw: null });
    setUploadOpen(false);
    setSelectedFiles([]);
    setDragActive(false);
    setUploadError(null);
    setUrlOpen(false);
    setUrlType("url");
    setUrlValue("");
    setUrlName("");
    setUrlError(null);
    setPendingDelete(null);
    setJobsAccessDenied(false);
    handledMissingDetailIdsRef.current.clear();
    reconcileNotFoundAfterRef.current.clear();
    reconciledDeletedActivityIdsRef.current.clear();
    seenJobIdsRef.current.clear();
    lastPurgedByQueryRef.current.clear();
    handledHeadSigRef.current = null;
    lastHeadAttemptRef.current = null;
    mirroredHeadUpdatedAtRef.current = 0;
    lastSyncedJobsAtRef.current = 0;
    lastSyncedJobsCountRef.current = 0;
    historyInitializedScopeRef.current = null;
    refreshAllBatchRef.current = null;
    knownActiveIdsRef.current.clear();
    notifiedTerminalIdsRef.current.clear();
    seenTerminalIdsRef.current.clear();
    if (p.completedJob) {
      for (const id of p.completedJob.jobIds) {
        notifiedTerminalIdsRef.current.add(id);
        seenTerminalIdsRef.current.add(id);
      }
    }
    for (const id of completedJobIdsRef.current) {
      notifiedTerminalIdsRef.current.add(id);
      seenTerminalIdsRef.current.add(id);
    }
    prevCompletedSeqRef.current = p.completedJob?.seq ?? 0;
  }, [kbScope, p.completedJob]);

  useEffect(() => {
    for (const id of completedJobIds) {
      notifiedTerminalIdsRef.current.add(id);
      seenTerminalIdsRef.current.add(id);
      knownActiveIdsRef.current.delete(id);
    }
  }, [completedJobIds]);

  useEffect(() => {
    const next = p.completedJob;
    if (!next || next.seq <= 0 || next.seq === prevCompletedSeqRef.current) {
      return;
    }
    prevCompletedSeqRef.current = next.seq;
    let hasFresh = false;
    for (const id of next.jobIds) {
      if (
        !notifiedTerminalIdsRef.current.has(id) &&
        !completedJobIdsRef.current.has(id)
      ) {
        hasFresh = true;
      }
      notifiedTerminalIdsRef.current.add(id);
      seenTerminalIdsRef.current.add(id);
      knownActiveIdsRef.current.delete(id);
    }
    if (hasFresh) {
      bump("lint");
    }
  }, [p.completedJob, bump]);

  useEffect(() => {
    if (!p.activeJobId || jobsBlocked) return;
    if (
      notifiedTerminalIdsRef.current.has(p.activeJobId) ||
      completedJobIds.has(p.activeJobId) ||
      handledMissingDetailIdsRef.current.has(p.activeJobId) ||
      blockedJobs.has(p.activeJobId)
    )
      return;
    const existing = baseJobs.find((j) => j.id === p.activeJobId);
    if (!existing || ACTIVE_JOB.has(existing.status)) {
      knownActiveIdsRef.current.add(p.activeJobId);
    }
  }, [p.activeJobId, jobsBlocked, baseJobs, blockedJobs, completedJobIds]);

  const candidateActiveJobIds = useMemo(() => {
    if (!jobsEnabled || jobsBlocked) return [];
    const ids = new Set(
      baseJobs.filter((j) => ACTIVE_JOB.has(j.status)).map((j) => j.id),
    );
    if (p.activeJobId) {
      const existing = baseJobs.find((j) => j.id === p.activeJobId);
      if (!existing || ACTIVE_JOB.has(existing.status)) {
        ids.add(p.activeJobId);
      }
    }
    return [...ids];
  }, [jobsEnabled, jobsBlocked, baseJobs, p.activeJobId]);

  const isCachedJobTerminal = (jobId: string) => {
    const state = queryClient.getQueryState<T.CompileJob>(
      qk.kbJob(config, jobId),
    );
    if (!state || isTerminalAccessError(state.error)) return false;
    return state.data !== undefined && !ACTIVE_JOB.has(state.data.status);
  };

  const polledActiveJobIdsKey = candidateActiveJobIds
    .filter(
      (id) =>
        !blockedJobs.has(id) &&
        !completedJobIds.has(id) &&
        !notifiedTerminalIdsRef.current.has(id) &&
        !isCachedJobTerminal(id),
    )
    .join("|");

  const polledActiveJobIds = useMemo(
    () => (polledActiveJobIdsKey ? polledActiveJobIdsKey.split("|") : []),
    [polledActiveJobIdsKey],
  );

  const activeJobQueries = useQueries({
    queries: polledActiveJobIds.map((jobId) =>
      queryOptions({
        ...kbJobQuery(config, jobId),
        enabled: jobsEnabled && !jobsBlocked,
        refetchInterval: jobsBlocked
          ? false
          : (query) => {
              if (isTerminalAccessError(query.state.error)) return false;
              const st = query.state.data?.status;
              if (st && !ACTIVE_JOB.has(st)) return false;
              return ACTIVE_JOB_POLL_MS;
            },
        refetchIntervalInBackground: false,
      }),
    ),
  });

  const anyDetailAccessBlocked = activeJobQueries.some((q) =>
    isAccessDeniedError(q.error),
  );
  const jobsAccessBlocked = jobsBlocked || anyDetailAccessBlocked;
  const jobsAccessBlockedRef = useRef(jobsAccessBlocked);
  jobsAccessBlockedRef.current = jobsAccessBlocked;
  const anyPrimaryAccessDenied =
    shellKbDenied ||
    jobsAccessDenied ||
    anyDetailAccessBlocked ||
    (sourcesEnabled && isAccessDeniedError(sourcesQuery.error)) ||
    (pagesEnabled && isAccessDeniedError(pagesQuery.error)) ||
    (jobsEnabled && isAccessDeniedError(jobsQuery.error)) ||
    (claimsEnabled && isAccessDeniedError(claimsQuery.error)) ||
    (rawFilesEnabled && isAccessDeniedError(rawFilesQuery.error)) ||
    (section === "jobs" &&
      isAccessDeniedError(cachedHeadState?.error) &&
      (cachedHeadState?.errorUpdatedAt ?? 0) >= jobsQuery.dataUpdatedAt);
  const allBlocked =
    shellKbDenied ||
    sourcesBlocked ||
    pagesBlocked ||
    jobsAccessBlocked ||
    claimsBlocked ||
    rawFilesBlocked ||
    anyPrimaryAccessDenied;

  const active404JobIds = useMemo(
    () =>
      polledActiveJobIds.filter((_, idx) =>
        isNotFoundError(activeJobQueries[idx]?.error),
      ),
    [polledActiveJobIds, activeJobQueries],
  );

  const activeDeniedJobKey = polledActiveJobIds
    .filter((_, idx) => isAccessDeniedError(activeJobQueries[idx]?.error))
    .join("|");

  const blockedNotFoundIds = useMemo(
    () =>
      [...blockedJobs.entries()]
        .filter(([, reason]) => reason === "not_found")
        .map(([id]) => id),
    [blockedJobs],
  );

  const missingDetailJobIdSet = useMemo(
    () => new Set([...blockedNotFoundIds, ...active404JobIds]),
    [blockedNotFoundIds, active404JobIds],
  );
  const missingDetailJobIds = useMemo(
    () => [...missingDetailJobIdSet],
    [missingDetailJobIdSet],
  );

  const polledJobs = useMemo(
    () =>
      jobsAccessBlocked
        ? []
        : activeJobQueries
            .filter((q) => !isTerminalAccessError(q.error))
            .map((q) => q.data)
            .filter(
              (j): j is T.CompileJob =>
                j !== undefined && !missingDetailJobIdSet.has(j.id),
            ),
    [jobsAccessBlocked, activeJobQueries, missingDetailJobIdSet],
  );

  const cachedTerminalById = new Map<string, T.CompileJob>();
  if (!jobsAccessBlocked) {
    for (const id of candidateActiveJobIds) {
      if (missingDetailJobIdSet.has(id)) continue;
      const state = queryClient.getQueryState<T.CompileJob>(
        qk.kbJob(config, id),
      );
      if (
        state &&
        !isTerminalAccessError(state.error) &&
        state.data &&
        !ACTIVE_JOB.has(state.data.status)
      ) {
        cachedTerminalById.set(id, state.data);
      }
    }
  }

  const jobs = (() => {
    if (jobsAccessBlocked) return [];
    const visibleBaseJobs = missingDetailJobIdSet.size
      ? baseJobs.filter((j) => !missingDetailJobIdSet.has(j.id))
      : baseJobs;
    const byId = new Map<string, T.CompileJob>();
    for (const [id, job] of cachedTerminalById) {
      byId.set(id, job);
    }
    for (const job of polledJobs) {
      byId.set(job.id, job);
    }
    if (!byId.size) return visibleBaseJobs;
    const baseIds = new Set(visibleBaseJobs.map((j) => j.id));
    const extras = [...byId.values()].filter((j) => !baseIds.has(j.id));
    return [...extras, ...visibleBaseJobs.map((j) => byId.get(j.id) ?? j)];
  })();

  const activeJobs = jobs.filter(
    (j) =>
      ACTIVE_JOB.has(j.status) &&
      !completedJobIds.has(j.id) &&
      !notifiedTerminalIdsRef.current.has(j.id) &&
      !blockedJobs.has(j.id),
  );

  const hasActiveJobs =
    !jobsAccessBlocked &&
    (activeJobs.length > 0 ||
      polledActiveJobIds.some((jobId, idx) => {
        if (
          missingDetailJobIdSet.has(jobId) ||
          blockedJobs.has(jobId) ||
          completedJobIds.has(jobId)
        )
          return false;
        const q = activeJobQueries[idx];
        if (q && isTerminalAccessError(q.error)) return false;
        const polled = q?.data;
        return !polled || ACTIVE_JOB.has(polled.status);
      }));

  const jobsDataUpdateCount =
    queryClient.getQueryState(qk.kbJobs(config, kb.id))?.dataUpdateCount ?? 0;
  const jobsDataUpdateCountRef = useRef(jobsDataUpdateCount);
  jobsDataUpdateCountRef.current = jobsDataUpdateCount;

  const active404Key = active404JobIds.join("|");
  useEffect(() => {
    if (!active404Key) return;
    const freshIds = active404Key
      .split("|")
      .filter((id) => !handledMissingDetailIdsRef.current.has(id));
    if (!freshIds.length) return;
    for (const id of freshIds) {
      handledMissingDetailIdsRef.current.add(id);
      reconcileNotFoundAfterRef.current.set(id, jobsDataUpdateCountRef.current);
      knownActiveIdsRef.current.delete(id);
      onBlockJob?.(id, "not_found");
      purgeQueryData(queryClient, qk.kbJob(config, id));
    }
    void queryClient.invalidateQueries({
      queryKey: qk.kbJobs(config, kb.id),
      exact: true,
    });
  }, [active404Key, onBlockJob, queryClient, config, kb.id]);

  const terminalPolledKey = [
    ...new Set([
      ...polledJobs.filter((j) => !ACTIVE_JOB.has(j.status)).map((j) => j.id),
      ...cachedTerminalById.keys(),
    ]),
  ]
    .filter(
      (id) =>
        !notifiedTerminalIdsRef.current.has(id) && !completedJobIds.has(id),
    )
    .join("|");

  useEffect(() => {
    if (!terminalPolledKey) return;
    const freshIds = terminalPolledKey
      .split("|")
      .filter(
        (id) =>
          !notifiedTerminalIdsRef.current.has(id) &&
          !completedJobIdsRef.current.has(id),
      );
    if (!freshIds.length) return;
    for (const id of freshIds) {
      notifiedTerminalIdsRef.current.add(id);
      seenTerminalIdsRef.current.add(id);
      knownActiveIdsRef.current.delete(id);
      onJobCompleted?.(id);
    }
    const remainingActiveId = [...knownActiveIdsRef.current].at(-1) ?? null;
    const activityKey = qk.kbActivity(config, kb.id);
    const prevActivityState =
      queryClient.getQueryState<T.KbActivity>(activityKey);
    const prevActivity = prevActivityState?.data;
    if (
      prevActivity?.activeJobId &&
      freshIds.includes(prevActivity.activeJobId)
    ) {
      queryClient.setQueryData<T.KbActivity>(
        activityKey,
        {
          ...prevActivity,
          activeJobId: remainingActiveId,
        },
        { updatedAt: prevActivityState?.dataUpdatedAt ?? 0 },
      );
    }
    bump("lint");
    void invalidateKbData(queryClient, config, kb.id, kb.workspaceId);
  }, [
    terminalPolledKey,
    onJobCompleted,
    bump,
    queryClient,
    config,
    kb.id,
    kb.workspaceId,
  ]);

  useEffect(() => {
    if (
      !jobsEnabled ||
      jobsAccessBlocked ||
      jobsQuery.isError ||
      !jobsQuery.data
    ) {
      return;
    }
    const historySig = getJobHeadSig(
      jobsQuery.data.jobs[0],
      jobsQuery.data.total,
    );
    if (handledHeadSigRef.current === null) {
      handledHeadSigRef.current = historySig;
    }
    const jobsAt = jobsQuery.dataUpdatedAt || Date.now();
    if (
      jobsAt > lastSyncedJobsAtRef.current ||
      jobsDataUpdateCount !== lastSyncedJobsCountRef.current
    ) {
      lastSyncedJobsAtRef.current = jobsAt;
      lastSyncedJobsCountRef.current = jobsDataUpdateCount;
      const headKey = qk.kbLatestJobHead(config, kb.id);
      const existingHead = queryClient.getQueryState(headKey);
      if (
        !existingHead ||
        existingHead.dataUpdatedAt <= jobsAt ||
        existingHead.status === "error"
      ) {
        queryClient.setQueryData(headKey, toJobHeadSnapshot(jobsQuery.data), {
          updatedAt: jobsAt,
        });
        const mirroredAt =
          queryClient.getQueryState(headKey)?.dataUpdatedAt ?? jobsAt;
        mirroredHeadUpdatedAtRef.current = mirroredAt;
        handledHeadSigRef.current = historySig;
        lastHeadAttemptRef.current = {
          sig: historySig,
          updatedAt: mirroredAt,
        };
      }
    }
  }, [
    jobsEnabled,
    jobsAccessBlocked,
    jobsQuery.isError,
    jobsQuery.data,
    jobsQuery.dataUpdatedAt,
    jobsDataUpdateCount,
    queryClient,
    config,
    kb.id,
  ]);

  const hasPendingActive404 = active404JobIds.some(
    (id) => !handledMissingDetailIdsRef.current.has(id),
  );

  const idleHeadEnabled =
    section === "jobs" &&
    !jobsQuery.isPending &&
    !jobsQuery.isFetching &&
    !hasActiveJobs &&
    !hasPendingActive404 &&
    !terminalPolledKey &&
    !jobsAccessBlocked &&
    !headBlocked;

  const latestJobHeadQuery = useQuery({
    ...kbLatestJobHeadQuery(config, kb.id),
    enabled: idleHeadEnabled,
    staleTime: IDLE_JOB_POLL_MS,
    refetchOnMount: false,
    initialData:
      !jobsAccessBlocked && jobsQuery.data
        ? toJobHeadSnapshot(jobsQuery.data)
        : undefined,
    initialDataUpdatedAt: !jobsAccessBlocked
      ? jobsQuery.dataUpdatedAt
      : undefined,
    refetchInterval: (query) =>
      jobsAccessBlocked || isTerminalAccessError(query.state.error)
        ? false
        : IDLE_JOB_POLL_MS,
    refetchIntervalInBackground: false,
  });

  useEffect(() => {
    for (const j of jobsQuery.data?.jobs ?? []) {
      seenJobIdsRef.current.add(j.id);
    }
    for (const id of polledActiveJobIds) {
      seenJobIdsRef.current.add(id);
    }
    for (const id of blockedJobs.keys()) {
      seenJobIdsRef.current.add(id);
    }
    if (p.activeJobId) seenJobIdsRef.current.add(p.activeJobId);
    if (p.jobId) seenJobIdsRef.current.add(p.jobId);
    const headId = latestJobHeadQuery.data?.jobs[0]?.id;
    if (headId) seenJobIdsRef.current.add(headId);
  }, [
    jobsQuery.data,
    polledActiveJobIds,
    blockedJobs,
    p.activeJobId,
    p.jobId,
    latestJobHeadQuery.data,
  ]);

  useEffect(() => {
    if (!activeDeniedJobKey) return;
    for (const id of activeDeniedJobKey.split("|")) {
      onBlockJob?.(id, "denied");
    }
    setJobsAccessDenied(true);
  }, [activeDeniedJobKey, onBlockJob]);

  const terminalErrorEntries: Array<[string, string]> = [];
  if (sourcesEnabled && isTerminalAccessError(sourcesQuery.error)) {
    terminalErrorEntries.push([
      "sources",
      `${sourcesQuery.errorUpdatedAt}:${sourcesQuery.errorUpdateCount}`,
    ]);
  }
  if (pagesEnabled && isTerminalAccessError(pagesQuery.error)) {
    terminalErrorEntries.push([
      "pages",
      `${pagesQuery.errorUpdatedAt}:${pagesQuery.errorUpdateCount}`,
    ]);
  }
  if (jobsEnabled && isTerminalAccessError(jobsQuery.error)) {
    terminalErrorEntries.push([
      "jobs",
      `${jobsQuery.errorUpdatedAt}:${jobsQuery.errorUpdateCount}`,
    ]);
  }
  if (claimsEnabled && isTerminalAccessError(claimsQuery.error)) {
    terminalErrorEntries.push([
      "claims",
      `${claimsQuery.errorUpdatedAt}:${claimsQuery.errorUpdateCount}`,
    ]);
  }
  if (rawFilesEnabled && isTerminalAccessError(rawFilesQuery.error)) {
    terminalErrorEntries.push([
      "rawFiles",
      `${rawFilesQuery.errorUpdatedAt}:${rawFilesQuery.errorUpdateCount}`,
    ]);
  }
  if (
    section === "jobs" &&
    isTerminalAccessError(latestJobHeadQuery.error) &&
    latestJobHeadQuery.errorUpdatedAt >= jobsQuery.dataUpdatedAt
  ) {
    terminalErrorEntries.push([
      "head",
      `${latestJobHeadQuery.errorUpdatedAt}:${latestJobHeadQuery.errorUpdateCount}`,
    ]);
  } else if (
    section === "jobs" &&
    isTerminalAccessError(cachedHeadState?.error) &&
    (cachedHeadState?.errorUpdatedAt ?? 0) >= jobsQuery.dataUpdatedAt
  ) {
    terminalErrorEntries.push([
      "head",
      `${cachedHeadState?.errorUpdatedAt ?? 0}:${cachedHeadState?.errorUpdateCount ?? 0}`,
    ]);
  }
  polledActiveJobIds.forEach((jobId, idx) => {
    const q = activeJobQueries[idx];
    if (q && isAccessDeniedError(q.error)) {
      terminalErrorEntries.push([
        `job:${jobId}`,
        `${q.errorUpdatedAt}:${q.errorUpdateCount}`,
      ]);
    }
  });
  const terminalErrorSig = terminalErrorEntries
    .map(([k, v]) => `${k}=${v}`)
    .join("|");

  const hasLocalAccessDenied =
    jobsAccessDenied ||
    anyDetailAccessBlocked ||
    (sourcesEnabled && isAccessDeniedError(sourcesQuery.error)) ||
    (pagesEnabled && isAccessDeniedError(pagesQuery.error)) ||
    (jobsEnabled && isAccessDeniedError(jobsQuery.error)) ||
    (claimsEnabled && isAccessDeniedError(claimsQuery.error)) ||
    (rawFilesEnabled && isAccessDeniedError(rawFilesQuery.error)) ||
    (section === "jobs" &&
      ((isAccessDeniedError(latestJobHeadQuery.error) &&
        latestJobHeadQuery.errorUpdatedAt >= jobsQuery.dataUpdatedAt) ||
        (isAccessDeniedError(cachedHeadState?.error) &&
          (cachedHeadState?.errorUpdatedAt ?? 0) >= jobsQuery.dataUpdatedAt)));

  useEffect(() => {
    if (!anyPrimaryAccessDenied && !allBlocked && !hasLocalAccessDenied) {
      lastPurgedByQueryRef.current.clear();
      return;
    }
    const entries = terminalErrorSig
      ? terminalErrorSig.split("|").map((pair) => {
          const eq = pair.indexOf("=");
          return [pair.slice(0, eq), pair.slice(eq + 1)] as const;
        })
      : [];
    const hasFreshError = entries.some(
      ([k, v]) => lastPurgedByQueryRef.current.get(k) !== v,
    );
    if (!hasFreshError) return;
    for (const [k, v] of entries) {
      lastPurgedByQueryRef.current.set(k, v);
    }
    set((st) =>
      st.drawerSource !== null || st.drawerRaw !== null
        ? { drawerSource: null, drawerRaw: null }
        : {},
    );
    const jobIds = [
      ...new Set([
        ...seenJobIdsRef.current,
        ...polledActiveJobIds,
        ...knownActiveIdsRef.current,
        ...blockedJobs.keys(),
        ...(jobsQuery.data?.jobs.map((j) => j.id) ?? []),
        ...(p.activeJobId ? [p.activeJobId] : []),
        ...(p.jobId ? [p.jobId] : []),
      ]),
    ];
    purgeKbCache(queryClient, config, kb.id, jobIds);
    if (hasLocalAccessDenied) {
      onKbAccessDenied?.();
    }
  }, [
    anyPrimaryAccessDenied,
    allBlocked,
    hasLocalAccessDenied,
    terminalErrorSig,
    config,
    kb.id,
    queryClient,
    polledActiveJobIds,
    blockedJobs,
    jobsQuery.data,
    p.activeJobId,
    p.jobId,
    onKbAccessDenied,
  ]);

  useEffect(() => {
    if (jobsQuery.isError && !jobsAccessBlocked) {
      handledHeadSigRef.current = null;
    }
  }, [jobsQuery.isError, jobsQuery.errorUpdatedAt, jobsAccessBlocked]);

  useEffect(() => {
    if (
      !jobsEnabled ||
      jobsAccessBlocked ||
      jobsQuery.isError ||
      !jobsQuery.data
    )
      return;

    const isInitialized = historyInitializedScopeRef.current === kbScope;
    const completedIds: string[] = [];
    const initialTerminalSyncIds: string[] = [];
    let hasTransitionedFromActive = false;
    for (const job of jobsQuery.data.jobs) {
      if (ACTIVE_JOB.has(job.status)) {
        if (
          !notifiedTerminalIdsRef.current.has(job.id) &&
          !completedJobIdsRef.current.has(job.id) &&
          !handledMissingDetailIdsRef.current.has(job.id) &&
          !blockedJobsRef.current.has(job.id)
        ) {
          knownActiveIdsRef.current.add(job.id);
        }
        continue;
      }
      const wasKnownActive = knownActiveIdsRef.current.has(job.id);
      const wasBlockedNotFound =
        blockedJobsRef.current.get(job.id) === "not_found";
      knownActiveIdsRef.current.delete(job.id);
      const unseenTerminal =
        !seenTerminalIdsRef.current.has(job.id) &&
        !notifiedTerminalIdsRef.current.has(job.id) &&
        !completedJobIdsRef.current.has(job.id);
      seenTerminalIdsRef.current.add(job.id);
      if (
        unseenTerminal &&
        (isInitialized || wasKnownActive || wasBlockedNotFound)
      ) {
        if (wasKnownActive || wasBlockedNotFound) {
          hasTransitionedFromActive = true;
        }
        notifiedTerminalIdsRef.current.add(job.id);
        completedIds.push(job.id);
      } else if (!completedJobIdsRef.current.has(job.id)) {
        notifiedTerminalIdsRef.current.add(job.id);
        initialTerminalSyncIds.push(job.id);
      }
    }
    historyInitializedScopeRef.current = kbScope;

    if (initialTerminalSyncIds.length > 0) {
      for (const id of initialTerminalSyncIds) {
        onJobCompleted?.(id);
      }
    }

    const batch = refreshAllBatchRef.current;
    const matchesBatch = Boolean(
      batch &&
      batch.scope === kbScope &&
      jobsQuery.dataUpdatedAt >= batch.startedAt &&
      (batch.active || jobsQuery.dataUpdatedAt === batch.jobsSettledAt),
    );
    if (matchesBatch && batch && !batch.active) {
      refreshAllBatchRef.current = null;
    }

    if (completedIds.length > 0) {
      const activityState = queryClient.getQueryState<T.KbActivity>(
        qk.kbActivity(config, kb.id),
      );
      const newlyCompletedSet = new Set(completedIds);
      for (const id of completedIds) {
        onJobCompleted?.(id);
      }
      const remainingActiveId = [...knownActiveIdsRef.current].at(-1) ?? null;
      const activityKey = qk.kbActivity(config, kb.id);
      const prevActivity = activityState?.data;
      if (
        prevActivity?.activeJobId &&
        newlyCompletedSet.has(prevActivity.activeJobId)
      ) {
        queryClient.setQueryData<T.KbActivity>(
          activityKey,
          {
            ...prevActivity,
            activeJobId: remainingActiveId,
          },
          { updatedAt: activityState?.dataUpdatedAt ?? 0 },
        );
      }
      bump("lint");
      let skipActivity = false;
      if (matchesBatch && batch) {
        const activityInFlight = activityState?.fetchStatus === "fetching";
        const activityFreshAndClean =
          activityState?.status === "success" &&
          activityState.fetchStatus === "idle" &&
          activityState.dataUpdatedAt >= batch.startedAt &&
          !activityState.error &&
          (!activityState.data?.activeJobId ||
            !newlyCompletedSet.has(activityState.data.activeJobId));
        if (
          !hasTransitionedFromActive &&
          (activityInFlight || activityFreshAndClean)
        ) {
          skipActivity = true;
        }
        if (refreshAllBatchRef.current === batch) {
          refreshAllBatchRef.current = null;
        }
      }
      void invalidateKbData(queryClient, config, kb.id, kb.workspaceId, {
        skipActivity,
        skipSubkeys: ["jobs"],
      });
    }
  }, [
    jobsEnabled,
    jobsAccessBlocked,
    jobsQuery.isError,
    jobsQuery.data,
    jobsQuery.dataUpdatedAt,
    kbScope,
    queryClient,
    config,
    kb.id,
    kb.workspaceId,
    onJobCompleted,
    bump,
  ]);

  useEffect(() => {
    if (
      !jobsEnabled ||
      jobsAccessBlocked ||
      jobsQuery.isError ||
      jobsQuery.isFetching ||
      !jobsQuery.data
    ) {
      return;
    }
    const jobsById = new Map(jobsQuery.data.jobs.map((j) => [j.id, j]));
    const resolvedIds: string[] = [];
    for (const [id, reason] of blockedJobs) {
      if (reason !== "not_found") continue;
      const minUpdateCount = reconcileNotFoundAfterRef.current.get(id);
      if (
        minUpdateCount !== undefined &&
        jobsDataUpdateCount <= minUpdateCount
      ) {
        continue;
      }
      reconcileNotFoundAfterRef.current.delete(id);
      const row = jobsById.get(id);
      if (row && ACTIVE_JOB.has(row.status)) {
        continue;
      }
      if (!row && p.activeJobId === id) {
        const activityState = queryClient.getQueryState(
          qk.kbActivity(config, kb.id),
        );
        if (
          !reconciledDeletedActivityIdsRef.current.has(id) &&
          !isTerminalAccessError(activityState?.error)
        ) {
          reconciledDeletedActivityIdsRef.current.add(id);
          const reconcileScope = kbScope;
          void queryClient
            .invalidateQueries({
              queryKey: qk.kbActivity(config, kb.id),
              exact: true,
            })
            .finally(() => {
              if (kbScopeRef.current !== reconcileScope) return;
              const nextState = queryClient.getQueryState<T.KbActivity>(
                qk.kbActivity(config, kb.id),
              );
              if (
                nextState?.status !== "success" ||
                nextState.data?.activeJobId === id
              ) {
                reconciledDeletedActivityIdsRef.current.delete(id);
              }
            });
        }
        continue;
      }
      resolvedIds.push(id);
      handledMissingDetailIdsRef.current.delete(id);
      reconciledDeletedActivityIdsRef.current.delete(id);
    }
    for (const id of [...handledMissingDetailIdsRef.current]) {
      const minUpdateCount = reconcileNotFoundAfterRef.current.get(id);
      if (
        minUpdateCount !== undefined &&
        jobsDataUpdateCount <= minUpdateCount
      ) {
        continue;
      }
      const row = jobsById.get(id);
      if (!row || !ACTIVE_JOB.has(row.status)) {
        if (!row && p.activeJobId === id) continue;
        handledMissingDetailIdsRef.current.delete(id);
      }
    }
    if (resolvedIds.length > 0) {
      onClearBlockedJobs?.(resolvedIds);
    }
  }, [
    jobsEnabled,
    jobsAccessBlocked,
    jobsQuery.isError,
    jobsQuery.isFetching,
    jobsQuery.data,
    jobsQuery.dataUpdatedAt,
    jobsDataUpdateCount,
    p.activeJobId,
    blockedJobs,
    onClearBlockedJobs,
    kbScope,
    queryClient,
    config,
    kb.id,
  ]);

  const latestHeadJob = latestJobHeadQuery.data?.jobs[0];
  const latestHeadTotal =
    latestJobHeadQuery.data?.pagination?.total ?? jobsQuery.data?.total;
  const latestHeadSig =
    !headBlocked && latestJobHeadQuery.data
      ? getJobHeadSig(latestHeadJob, latestHeadTotal)
      : null;
  const latestHeadUpdatedAt = latestJobHeadQuery.dataUpdatedAt;
  const matchingHistoryJob = latestHeadJob
    ? jobsQuery.data?.jobs.find((j) => j.id === latestHeadJob.id)
    : undefined;
  const headDiffersFromHistory = Boolean(
    !jobsQuery.data ||
    (latestHeadJob
      ? !matchingHistoryJob ||
        matchingHistoryJob.status !== latestHeadJob.status ||
        matchingHistoryJob.updatedAt !== latestHeadJob.updatedAt
      : jobsQuery.data.jobs.length > 0) ||
    (latestHeadTotal !== undefined && jobsQuery.data.total !== latestHeadTotal),
  );
  const historyMissingOrStale = jobsQuery.isError || headDiffersFromHistory;

  useEffect(() => {
    if (!idleHeadEnabled || !latestHeadSig) return;
    if (
      mirroredHeadUpdatedAtRef.current > 0 &&
      latestHeadUpdatedAt <= mirroredHeadUpdatedAtRef.current
    ) {
      return;
    }
    const headState = queryClient.getQueryState(
      qk.kbLatestJobHead(config, kb.id),
    );
    if (headState && headState.dataUpdatedAt !== latestHeadUpdatedAt) {
      return;
    }
    const jobsKey = qk.kbJobs(config, kb.id);
    const jobsState = queryClient.getQueryState(jobsKey);
    const isJobsErrored = jobsState
      ? jobsState.status === "error"
      : jobsQuery.isError;
    const currentJobsData =
      queryClient.getQueryData<{ jobs: T.CompileJob[]; total: number }>(
        jobsKey,
      ) ?? jobsQuery.data;
    const currentMatchingJob = latestHeadJob
      ? currentJobsData?.jobs.find((j) => j.id === latestHeadJob.id)
      : undefined;
    const headMatchesCurrentJobs = Boolean(
      !isJobsErrored &&
      currentJobsData &&
      (latestHeadJob
        ? currentMatchingJob &&
          currentMatchingJob.status === latestHeadJob.status &&
          currentMatchingJob.updatedAt === latestHeadJob.updatedAt
        : currentJobsData.jobs.length === 0) &&
      (latestHeadTotal === undefined ||
        currentJobsData.total === latestHeadTotal),
    );
    if (headMatchesCurrentJobs || !historyMissingOrStale) {
      handledHeadSigRef.current = latestHeadSig;
      return;
    }
    const lastAttempt = lastHeadAttemptRef.current;
    const isFreshHeadPoll =
      !lastAttempt || latestHeadUpdatedAt > lastAttempt.updatedAt;
    const headDiffers = latestHeadSig !== handledHeadSigRef.current;
    if (!headDiffers && !isFreshHeadPoll) return;
    if (
      isJobsErrored &&
      !headDiffersFromHistory &&
      latestHeadUpdatedAt <= jobsQuery.errorUpdatedAt
    ) {
      return;
    }
    if (
      lastAttempt &&
      lastAttempt.sig === latestHeadSig &&
      latestHeadUpdatedAt <= lastAttempt.updatedAt
    ) {
      return;
    }
    lastHeadAttemptRef.current = {
      sig: latestHeadSig,
      updatedAt: latestHeadUpdatedAt,
    };
    handledHeadSigRef.current = latestHeadSig;
    const resetIfJobsErrored = () => {
      if (queryClient.getQueryState(jobsKey)?.status === "error") {
        handledHeadSigRef.current = null;
      }
    };
    const isFreshTerminalHead =
      latestHeadJob !== undefined &&
      !ACTIVE_JOB.has(latestHeadJob.status) &&
      !notifiedTerminalIdsRef.current.has(latestHeadJob.id) &&
      !seenTerminalIdsRef.current.has(latestHeadJob.id) &&
      !completedJobIdsRef.current.has(latestHeadJob.id);
    if (isFreshTerminalHead) {
      notifiedTerminalIdsRef.current.add(latestHeadJob.id);
      seenTerminalIdsRef.current.add(latestHeadJob.id);
      knownActiveIdsRef.current.delete(latestHeadJob.id);
      onJobCompleted?.(latestHeadJob.id);
      bump("lint");
      void invalidateKbData(queryClient, config, kb.id, kb.workspaceId).then(
        resetIfJobsErrored,
        () => {
          handledHeadSigRef.current = null;
        },
      );
      return;
    }
    if (
      latestHeadJob &&
      ACTIVE_JOB.has(latestHeadJob.status) &&
      !notifiedTerminalIdsRef.current.has(latestHeadJob.id) &&
      !completedJobIdsRef.current.has(latestHeadJob.id)
    ) {
      knownActiveIdsRef.current.add(latestHeadJob.id);
    }
    void queryClient
      .invalidateQueries({
        queryKey: jobsKey,
        exact: true,
      })
      .then(resetIfJobsErrored, () => {
        handledHeadSigRef.current = null;
      });
  }, [
    idleHeadEnabled,
    latestHeadSig,
    latestHeadTotal,
    latestHeadUpdatedAt,
    headDiffersFromHistory,
    historyMissingOrStale,
    jobsQuery.data,
    jobsQuery.isError,
    jobsQuery.errorUpdatedAt,
    latestHeadJob,
    queryClient,
    config,
    kb.id,
    kb.workspaceId,
    onJobCompleted,
    bump,
  ]);

  const refreshAll = useCallback(
    (
      silent = false,
      options?: { skipActiveJobs?: boolean; skipJobs?: boolean },
    ) => {
      const opts = silent ? { cancelRefetch: false } : undefined;
      const tasks: Promise<unknown>[] = [];
      const startedAt = Date.now();
      const removedJobIds = new Set<string>();
      const hadMissingDetails = handledMissingDetailIdsRef.current.size > 0;
      const hadBlockedJobs = blockedJobsRef.current.size > 0;
      const wasAccessBlocked = allBlocked;
      if (!silent) {
        setJobsAccessDenied(false);
        for (const id of blockedJobsRef.current.keys()) {
          removedJobIds.add(id);
          queryClient.removeQueries({
            queryKey: qk.kbJob(config, id),
            exact: true,
          });
        }
        onClearBlockedJobs?.();
        for (const id of handledMissingDetailIdsRef.current) {
          removedJobIds.add(id);
          queryClient.removeQueries({
            queryKey: qk.kbJob(config, id),
            exact: true,
          });
        }
        handledMissingDetailIdsRef.current.clear();
        reconcileNotFoundAfterRef.current.clear();
        reconciledDeletedActivityIdsRef.current.clear();
      }
      if (sourcesEnabled && (!silent || !sourcesBlocked)) {
        tasks.push(
          queryClient.invalidateQueries(
            { queryKey: qk.kbSources(config, kb.id) },
            opts,
          ),
        );
      }
      if (pagesEnabled && (!silent || !pagesBlocked)) {
        tasks.push(
          queryClient.invalidateQueries(
            { queryKey: qk.kbPages(config, kb.id) },
            opts,
          ),
        );
      }
      if (!silent && headBlocked) {
        queryClient.removeQueries({
          queryKey: qk.kbLatestJobHead(config, kb.id),
          exact: true,
        });
      }
      let jobsTask: Promise<void> | null = null;
      if (
        jobsEnabled &&
        !options?.skipJobs &&
        (!silent || !jobsAccessBlocked)
      ) {
        jobsTask = queryClient.invalidateQueries(
          { queryKey: qk.kbJobs(config, kb.id), exact: true },
          opts,
        );
        tasks.push(jobsTask);
      }
      if (
        !silent &&
        (section === "jobs" ||
          hadMissingDetails ||
          hadBlockedJobs ||
          wasAccessBlocked)
      ) {
        tasks.push(
          queryClient.invalidateQueries(
            {
              queryKey: qk.kbActivity(config, kb.id),
              exact: true,
            },
            { cancelRefetch: false },
          ),
        );
      }
      if (claimsEnabled && (!silent || !claimsBlocked)) {
        tasks.push(
          queryClient.invalidateQueries(
            { queryKey: qk.kbClaims(config, kb.id) },
            opts,
          ),
        );
      }
      if (rawFilesEnabled && (!silent || !rawFilesBlocked)) {
        tasks.push(
          queryClient.invalidateQueries(
            { queryKey: qk.kbRawFiles(config, kb.id) },
            opts,
          ),
        );
      }
      if (jobsTask) {
        const batch = {
          scope: kbScope,
          startedAt,
          jobsSettledAt: null as number | null,
          active: true,
        };
        refreshAllBatchRef.current = batch;
        void jobsTask.finally(() => {
          batch.active = false;
          batch.jobsSettledAt =
            queryClient.getQueryState(qk.kbJobs(config, kb.id))
              ?.dataUpdatedAt ?? null;
        });
      }
      if (!options?.skipActiveJobs && (!silent || !jobsAccessBlocked)) {
        for (const id of polledActiveJobIds) {
          if (removedJobIds.has(id)) continue;
          const err = queryClient.getQueryState(qk.kbJob(config, id))?.error;
          if (silent && isTerminalAccessError(err)) continue;
          tasks.push(
            queryClient.invalidateQueries(
              { queryKey: qk.kbJob(config, id) },
              opts,
            ),
          );
        }
      }
      void Promise.all(tasks);
    },
    [
      queryClient,
      config,
      kb.id,
      kbScope,
      section,
      sourcesEnabled,
      sourcesBlocked,
      pagesEnabled,
      pagesBlocked,
      jobsEnabled,
      jobsAccessBlocked,
      headBlocked,
      claimsEnabled,
      claimsBlocked,
      rawFilesEnabled,
      rawFilesBlocked,
      allBlocked,
      onClearBlockedJobs,
      polledActiveJobIds,
    ],
  );

  const refreshAllRef = useRef(refreshAll);
  refreshAllRef.current = refreshAll;
  const polledActiveJobIdsRef = useRef(polledActiveJobIds);
  polledActiveJobIdsRef.current = polledActiveJobIds;
  const missingDetailJobIdsRef = useRef(missingDetailJobIds);
  missingDetailJobIdsRef.current = missingDetailJobIds;
  const activeJobIdRef = useRef(p.activeJobId);
  activeJobIdRef.current = p.activeJobId;
  const lastWakeAtRef = useRef(0);
  useEffect(() => {
    if (!jobsEnabled) return;
    let cancelled = false;
    const watchSection = section === "jobs" || section === "sources";
    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastWakeAtRef.current < FOCUS_REFRESH_THROTTLE_MS) return;
      const wakeJobIds = polledActiveJobIdsRef.current.filter((id) => {
        if (blockedJobsRef.current.has(id)) return false;
        const err = queryClient.getQueryState(qk.kbJob(config, id))?.error;
        return !isTerminalAccessError(err);
      });
      if (wakeJobIds.length > 0) {
        lastWakeAtRef.current = now;
        const wakeScope = kbScope;
        void Promise.all(
          wakeJobIds.map((id) =>
            queryClient
              .fetchQuery({ ...kbJobQuery(config, id), staleTime: 0 })
              .catch(() => undefined),
          ),
        ).then(() => {
          if (cancelled || kbScopeRef.current !== wakeScope) return;
          const anyTerminalOrBlocked = wakeJobIds.some((id) => {
            const state = queryClient.getQueryState<T.CompileJob>(
              qk.kbJob(config, id),
            );
            if (!state) return false;
            if (isTerminalAccessError(state.error)) return true;
            return (
              state.data !== undefined && !ACTIVE_JOB.has(state.data.status)
            );
          });
          if (!anyTerminalOrBlocked) {
            if (watchSection) {
              refreshAllRef.current(true, { skipActiveJobs: true });
            } else if (!jobsAccessBlockedRef.current) {
              void queryClient.invalidateQueries(
                { queryKey: qk.kbJobs(config, kb.id), exact: true },
                { cancelRefetch: false },
              );
            }
          }
        });
        return;
      }
      const missingIds = missingDetailJobIdsRef.current;
      if (missingIds.length > 0 && !jobsAccessBlockedRef.current) {
        lastWakeAtRef.current = now;
        const wakeScope = kbScope;
        void queryClient
          .refetchQueries(
            { queryKey: qk.kbJobs(config, kb.id), exact: true },
            { cancelRefetch: false },
          )
          .then(() => {
            if (
              cancelled ||
              kbScopeRef.current !== wakeScope ||
              jobsAccessBlockedRef.current
            ) {
              return;
            }
            const jobsState = queryClient.getQueryState<{
              jobs: T.CompileJob[];
              total: number;
            }>(qk.kbJobs(config, kb.id));
            if (
              !jobsState ||
              jobsState.status !== "success" ||
              !jobsState.data
            ) {
              return;
            }
            const jobsById = new Map(jobsState.data.jobs.map((j) => [j.id, j]));
            const staleActivityId = activeJobIdRef.current;
            if (
              staleActivityId &&
              missingIds.includes(staleActivityId) &&
              !jobsById.has(staleActivityId) &&
              !reconciledDeletedActivityIdsRef.current.has(staleActivityId)
            ) {
              const activityState = queryClient.getQueryState<T.KbActivity>(
                qk.kbActivity(config, kb.id),
              );
              const activityAlreadyClean =
                activityState?.status === "success" &&
                activityState.data?.activeJobId !== staleActivityId;
              if (
                !activityAlreadyClean &&
                !isTerminalAccessError(activityState?.error)
              ) {
                reconciledDeletedActivityIdsRef.current.add(staleActivityId);
                void queryClient
                  .invalidateQueries(
                    { queryKey: qk.kbActivity(config, kb.id), exact: true },
                    { cancelRefetch: false },
                  )
                  .finally(() => {
                    if (kbScopeRef.current !== wakeScope) return;
                    const nextState = queryClient.getQueryState<T.KbActivity>(
                      qk.kbActivity(config, kb.id),
                    );
                    if (
                      nextState?.status !== "success" ||
                      nextState.data?.activeJobId === staleActivityId
                    ) {
                      reconciledDeletedActivityIdsRef.current.delete(
                        staleActivityId,
                      );
                    }
                  });
              }
            }
            const anyResolved = missingIds.some((id) => {
              const row = jobsById.get(id);
              return !row || !ACTIVE_JOB.has(row.status);
            });
            if (!anyResolved && watchSection) {
              refreshAllRef.current(true, {
                skipActiveJobs: true,
                skipJobs: true,
              });
            }
          });
        return;
      }
      if (watchSection) {
        lastWakeAtRef.current = now;
        refreshAllRef.current(true);
      } else {
        const jobsState = queryClient.getQueryState(qk.kbJobs(config, kb.id));
        if (
          jobsState?.status === "error" &&
          !jobsAccessBlockedRef.current &&
          !isTerminalAccessError(jobsState.error)
        ) {
          lastWakeAtRef.current = now;
          void queryClient.invalidateQueries(
            { queryKey: qk.kbJobs(config, kb.id), exact: true },
            { cancelRefetch: false },
          );
        }
      }
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [section, jobsEnabled, kbScope, kb.id, queryClient, config]);

  const enabledQueries = [
    sourcesEnabled ? sourcesQuery : null,
    pagesEnabled ? pagesQuery : null,
    jobsEnabled ? jobsQuery : null,
    claimsEnabled ? claimsQuery : null,
    rawFilesEnabled ? rawFilesQuery : null,
  ].filter((q): q is NonNullable<typeof q> => q !== null);

  const sourcesLoading =
    sourcesEnabled &&
    !sourcesBlocked &&
    (sourcesQuery.isPending ||
      (sourcesQuery.isFetching && sourcesQuery.data === undefined));
  const pagesLoading =
    pagesEnabled &&
    !pagesBlocked &&
    (pagesQuery.isPending ||
      (pagesQuery.isFetching && pagesQuery.data === undefined));
  const initialLoading = enabledQueries.some(
    (q) => q.isPending || (q.isFetching && q.data === undefined),
  );
  const sectionQueryKey =
    section === "faq"
      ? qk.kbFaqs(config, kb.id)
      : section === "feedback"
        ? qk.kbFeedback(config, kb.id)
        : section === "review"
          ? qk.kbProposals(config, kb.id)
          : null;
  const sectionFetching =
    useIsFetching(
      sectionQueryKey
        ? { queryKey: sectionQueryKey }
        : { predicate: () => false },
    ) > 0;
  const isRefreshing =
    enabledQueries.some((q) => q.isFetching) || sectionFetching;
  const failed =
    shellKbDenied ||
    ((enabledQueries.some(
      (q) =>
        q.isError && (q.data === undefined || isTerminalAccessError(q.error)),
    ) ||
      jobsAccessBlocked) &&
      !isRefreshing);
  const accessDenied =
    shellKbDenied ||
    jobsAccessDenied ||
    anyDetailAccessBlocked ||
    enabledQueries.some((q) => isAccessDeniedError(q.error)) ||
    (section === "jobs" &&
      (isAccessDeniedError(latestJobHeadQuery.error) ||
        isAccessDeniedError(cachedHeadState?.error)));
  const pollFailed =
    !jobsAccessBlocked &&
    (activeJobQueries.some(
      (q) => q.isError && !isTerminalAccessError(q.error),
    ) ||
      (jobsEnabled &&
        jobsQuery.isError &&
        jobsQuery.data !== undefined &&
        !isTerminalAccessError(jobsQuery.error)) ||
      (section === "jobs" &&
        latestJobHeadQuery.isError &&
        !headBlocked &&
        !isTerminalAccessError(latestJobHeadQuery.error)));

  const filteredSources = useMemo(() => {
    const q = s.query.trim().toLowerCase();
    return sources.filter(
      (x) =>
        (!p.connectionId || x.config.externalConnectionId === p.connectionId) &&
        matchesChannel(x, s.channel) &&
        (!q ||
          `${x.name} ${Ch.getSourceFilename(x) ?? ""} ${x.type} ${getProvider(x)} ${x.uri ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [sources, s.query, s.channel, p.connectionId]);

  const sourceStats = useMemo(
    () => ({
      ready: sources.filter((x) => x.status === "ready").length,
      chars: sources.reduce(
        (sum, x) => sum + Ch.getNumericMeta(x, "char_count"),
        0,
      ),
    }),
    [sources],
  );

  const pendingCompile = useMemo(() => {
    if (!sourceStats.ready) return { needed: false, uncompiled: false, n: 0 };
    if ((pages.length || kb.pageCount || 0) === 0)
      return { needed: true, uncompiled: true, n: sourceStats.ready };
    const latest = jobs.reduce((m, j) => {
      const ts =
        j.type === "compile" && j.status === "complete"
          ? Date.parse(j.updatedAt)
          : 0;
      return Number.isFinite(ts) && ts > m ? ts : m;
    }, 0);
    if (!latest)
      return { needed: true, uncompiled: false, n: sourceStats.ready };
    const n = sources.filter(
      (x) =>
        x.status === "ready" &&
        Date.parse(x.lastSyncedAt ?? x.updatedAt) > latest,
    ).length;
    return { needed: n > 0, uncompiled: false, n };
  }, [sourceStats.ready, pages.length, kb.pageCount, jobs, sources]);

  const sourceMap = useMemo(() => Md.buildSourceDisplayMap(sources), [sources]);
  const titleMap = useMemo(
    () => new Map(pages.map((pg) => [Md.normalizeWikiPath(pg.path), pg.title])),
    [pages],
  );
  const issues = useMemo(() => claimsData?.issues ?? [], [claimsData]);
  const healthRows = useMemo(
    () => buildHealthRows(pages, claimsData, issues, titleMap),
    [pages, claimsData, issues, titleMap],
  );
  const filteredHealth = useMemo(
    () => healthRows.filter((r) => s.health === "all" || s.health === r.state),
    [healthRows, s.health],
  );

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const incoming = Array.from(list);
    setUploadError(null);
    setSelectedFiles((prev) => {
      const seen = new Set(
        prev.map((f) => `${f.name}:${f.size}:${f.lastModified}`),
      );
      return [
        ...prev,
        ...incoming.filter((f) => {
          const key = `${f.name}:${f.size}:${f.lastModified}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      ];
    });
  };

  const resetUploadDialog = () => {
    setSelectedFiles([]);
    setDragActive(false);
    setUploadProgress("");
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleUploadFiles = async () => {
    if (!selectedFiles.length || uploading) return;
    setUploading(true);
    setUploadError(null);
    let uploaded = 0;
    try {
      for (let i = 0; i < selectedFiles.length; i += 1) {
        setUploadProgress(`${i + 1}/${selectedFiles.length}`);
        await uploadSourceFile(config, kb.id, selectedFiles[i]);
        uploaded += 1;
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbSources(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbActivity(config, kb.id),
          exact: true,
        }),
      ]);
      onBadgesChanged?.();
      setUploadOpen(false);
      resetUploadDialog();
      onNotify(`已上传 ${uploaded} 份资料`, "success");
    } catch (err) {
      if (uploaded > 0) {
        setSelectedFiles((prev) => prev.slice(uploaded));
        void queryClient.invalidateQueries({
          queryKey: qk.kbSources(config, kb.id),
        });
        void queryClient.invalidateQueries({
          queryKey: qk.kbActivity(config, kb.id),
          exact: true,
        });
        onBadgesChanged?.();
      }
      const message =
        err instanceof ApiClientError ? err.message : "上传资料失败，请重试";
      setUploadError(message);
      onNotify(message, "error");
    } finally {
      setUploading(false);
      setUploadProgress("");
    }
  };

  const handleIngestUrl = async (e: FormEvent) => {
    e.preventDefault();
    const uri = urlValue.trim();
    const name = urlName.trim();
    if (!uri || urlSubmitting) return;
    setUrlSubmitting(true);
    setUrlError(null);
    try {
      await ingestUrlSource(config, kb.id, {
        type: urlType,
        uri,
        ...(name ? { name } : {}),
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbSources(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbActivity(config, kb.id),
          exact: true,
        }),
      ]);
      onBadgesChanged?.();
      setUrlOpen(false);
      setUrlType("url");
      setUrlValue("");
      setUrlName("");
      onNotify("已添加资料", "success");
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : "添加网页资料失败，请重试";
      setUrlError(message);
      onNotify(message, "error");
    } finally {
      setUrlSubmitting(false);
    }
  };

  const handleDeleteSource = async () => {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    try {
      await deleteSource(config, kb.id, target.id);
      if (s.drawerSource?.id === target.id) {
        set({ drawerSource: null });
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbSources(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbActivity(config, kb.id),
          exact: true,
        }),
      ]);
      onBadgesChanged?.();
      setPendingDelete(null);
      onNotify("已删除资料", "success");
    } catch (err) {
      onNotify(
        err instanceof ApiClientError ? err.message : "删除资料失败，请重试",
        "error",
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleTriggerCompile = async (origin: "sources" | "jobs") => {
    if (compiling) return;
    setCompiling(true);
    try {
      const job = await triggerCompile(config, kb.id, { mode: "incremental" });
      knownActiveIdsRef.current.add(job.id);
      queryClient.setQueryData(qk.kbJob(config, job.id), job);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbJobs(config, kb.id),
          exact: true,
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbActivity(config, kb.id),
          exact: true,
        }),
      ]);
      onBadgesChanged?.();
      if (origin === "sources") {
        onNotify("已开始更新知识库", "success");
        onNavigateSection("jobs");
      } else {
        onNotify("已启动知识库更新", "success");
      }
    } catch (err) {
      onNotify(
        err instanceof ApiClientError ? err.message : "启动更新失败，请重试",
        "error",
      );
    } finally {
      setCompiling(false);
    }
  };

  const onDropFiles = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (uploading) return;
    addFiles(e.dataTransfer.files);
  };

  const refreshBtn = (label: string, onClick: () => void) => (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      disabled={isRefreshing}
      onClick={onClick}
    >
      {H.ic(L.RefreshCw, 14, isRefreshing ? "animate-spin" : "")}
    </Button>
  );

  if (failed)
    return (
      <PageShell>
        <PageHeader title={KB_VIEW_LABELS[section]} meta={kb.name} />
        <PageState
          title={accessDenied ? "没有访问权限" : "暂时无法加载内容"}
          description={
            accessDenied
              ? "当前账号没有查看此内容的权限，请联系工作区管理员或重试。"
              : "请检查网络后重试，当前知识库和筛选条件会保留。"
          }
          retry={() => {
            if (accessDenied) p.onRetryKbAccess?.();
            refreshAll(false);
            void recoverKbCache(queryClient, config, kb.id);
          }}
        />
      </PageShell>
    );

  if (section !== "sources") {
    const sectionIcon = {
      jobs: L.Hammer,
      quality: L.ListChecks,
      review: L.GitPullRequest,
      feedback: L.MessagesSquare,
      faq: L.MessageSquareText,
      exchange: L.PackageOpen,
    }[section];
    const title = KB_VIEW_LABELS[section];
    const selectedJob = p.jobId
      ? jobs.find((j) => j.id === p.jobId)
      : undefined;
    const featured = p.jobId ? selectedJob : (activeJobs[0] ?? jobs[0]);
    const progress = featured
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              featured.status === "complete" ? 100 : featured.progress,
            ),
          ),
        )
      : 0;
    const stepText = featured
      ? Md.localizeJobStep(
          featured.currentStep ?? featured.message,
          featured.status,
        )
      : "";
    const totalHealthClaims = healthRows.reduce(
      (sum, r) => sum + r.claimCount,
      0,
    );
    const totalHealthSources = healthRows.reduce(
      (sum, r) => sum + r.sourceCount,
      0,
    );
    const attentionHealthCount = healthRows.filter(
      (r) =>
        r.state === "drift" ||
        r.state === "expired" ||
        r.state === "draft" ||
        r.state === "unverified",
    ).length;
    const nonEmptyHealthOpts = Object.entries(healthLabels).flatMap(
      ([value, label]) => {
        const count = healthRows.filter((r) => r.state === value).length;
        return count > 0 || s.health === value
          ? [{ value: value as HealthState, label: `${label} (${count})` }]
          : [];
      },
    );
    const healthOpts: { value: HealthFilter; label: string }[] = [
      { value: "all", label: `全部 (${healthRows.length})` },
      ...nonEmptyHealthOpts,
    ];
    const showHealthFilter =
      nonEmptyHealthOpts.length > 1 || s.health !== "all";
    const qBase = { config, kbId: kb.id, onNotify };

    const pipelineCard = section === "jobs" &&
      featured &&
      (selectedJob ||
        activeJobs.length > 0 ||
        featured.status === "failed") && (
        <section className={cn(C.card, "flex flex-col gap-3.5 px-6 py-4")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[15px] font-semibold tracking-normal text-foreground">
                {jobType(featured.type)}
              </span>
              <Badge
                variant={
                  featured.status === "failed"
                    ? "destructive"
                    : featured.status === "complete"
                      ? "success"
                      : "accent"
                }
              >
                {Md.localizeJobStatus(featured.status)}
              </Badge>
              {stepText &&
                stepText !== Md.localizeJobStatus(featured.status) && (
                  <span className="text-[13px] text-muted-foreground">
                    {stepText}
                  </span>
                )}
            </div>
            <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-muted-foreground">
              {(featured.totalPages ?? 0) > 0 && (
                <span className="font-medium text-foreground">
                  {featured.completedPages ?? 0} / {featured.totalPages} 篇文档
                </span>
              )}
              <span className="font-semibold text-foreground">{progress}%</span>
              <span>{Md.formatRelativeTime(featured.updatedAt)}</span>
            </div>
          </div>
          <Prog.Progress value={progress} aria-label="更新进度">
            <Prog.ProgressTrack className="h-1.5 bg-surface-muted">
              <Prog.ProgressIndicator
                className={
                  featured.status === "failed"
                    ? "bg-err-dot"
                    : featured.status === "complete"
                      ? "bg-ok-dot"
                      : "bg-foreground"
                }
              />
            </Prog.ProgressTrack>
          </Prog.Progress>
          <div className="grid grid-cols-4 items-center gap-2 pt-0.5">
            {STAGES.map(([key, label], idx) => {
              const st = stageState(featured, key);
              const prevDone =
                idx > 0 && stageState(featured, STAGES[idx - 1][0]) === "done";
              const cls = {
                done: "font-medium text-foreground",
                active: "font-semibold text-foreground",
                failed: "font-semibold text-err",
                pending: "text-muted-foreground",
              }[st];
              return (
                <div key={key} className="flex min-w-0 items-center gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {st === "done" ? (
                      H.ic(L.CheckCircle2, 14, "shrink-0 text-ok")
                    ) : st === "active" ? (
                      spin(14)
                    ) : st === "failed" ? (
                      H.ic(L.AlertTriangle, 14, "shrink-0 text-err")
                    ) : (
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          prevDone ? "bg-foreground/35" : "bg-surface-active",
                        )}
                        aria-hidden
                      />
                    )}
                    <span className={cn("truncate text-[13px]", cls)}>
                      {label}
                    </span>
                  </div>
                  {idx < STAGES.length - 1 && (
                    <div
                      className={cn(
                        "h-px flex-1",
                        st === "done" ? "bg-ok-border" : "bg-surface-hover",
                      )}
                      aria-hidden
                    />
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] tabular-nums text-muted-foreground">
            <time dateTime={featured.createdAt}>
              提交于 {new Date(featured.createdAt).toLocaleString()}
            </time>
            {featured.finishedAt && (
              <time dateTime={featured.finishedAt}>
                结束于 {new Date(featured.finishedAt).toLocaleString()}
              </time>
            )}
            {!selectedJob &&
              b(
                "查看任务详情",
                () => onNavigateSection("jobs", featured.id),
                "link",
                "xs",
                "h-auto px-0",
              )}
          </div>
          {featured.status === "failed" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-err-border bg-err-bg px-3 py-2 text-[13px] text-err">
              <span
                role="alert"
                className="min-w-0 flex-1 [overflow-wrap:anywhere]"
              >
                {featured.error ||
                  featured.message ||
                  "更新失败，请检查资料状态后重试。"}
              </span>
            </div>
          )}
        </section>
      );

    const historyPanel = section === "jobs" && jobs.length > 0 && (
      <section className={C.card}>
        <div className={C.jHead}>
          <span>任务类型</span>
          <span>状态</span>
          <span>变更结果</span>
          <span className="text-right">最后更新</span>
        </div>
        <div className="divide-y divide-border-subtle/80">
          {(s.allHistory ? jobs : jobs.slice(0, 8)).map((job) => {
            const [jobStDot, jobStTxt] =
              job.status === "complete"
                ? ["bg-ok-dot", "text-text-secondary"]
                : job.status === "failed"
                  ? ["bg-err-dot", "font-medium text-err"]
                  : ["bg-foreground", "font-medium text-foreground"];
            return (
              <button
                type="button"
                key={job.id}
                className={cn(
                  C.jGrid,
                  "group w-full cursor-pointer bg-surface text-left outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
                )}
                onClick={() => onNavigateSection("jobs", job.id)}
                aria-label={`查看任务 ${job.id}，${Md.localizeJobStatus(job.status)}`}
              >
                <span className="flex min-w-0 flex-col items-start gap-0.5">
                  <span className="font-medium text-foreground">
                    {jobType(job.type)}
                  </span>
                  <span className="max-w-full truncate font-mono text-[12px] tabular-nums text-muted-foreground">
                    {job.id}
                  </span>
                </span>
                <span className="flex flex-col items-start gap-1">
                  {dotText(
                    jobStDot,
                    Md.localizeJobStatus(job.status),
                    jobStTxt,
                  )}
                </span>
                <span className={cn(C.mono, "text-text-secondary")}>
                  {jobResult(job)}
                </span>
                <span className="flex items-center justify-end gap-2 text-[12px] tabular-nums text-muted-foreground">
                  <time
                    dateTime={job.updatedAt}
                    title={new Date(job.updatedAt).toLocaleString()}
                  >
                    {Md.formatRelativeTime(job.updatedAt)}
                  </time>
                  {H.ic(
                    L.ChevronRight,
                    14,
                    "text-muted-foreground transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground motion-reduce:transition-none",
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {jobs.length > 8 && (
          <div className="border-t border-border-subtle bg-surface-subtle/60 px-6 py-2 text-center">
            {b(
              s.allHistory ? "收起历史记录" : `展开全部 ${jobs.length} 条记录`,
              () => set({ allHistory: !s.allHistory }),
              "ghost",
            )}
          </div>
        )}
      </section>
    );

    const issuesPanel = section === "quality" && issues.length > 0 && (
      <section className={C.card}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/80 px-6 py-2.5 text-[12px] font-medium text-foreground">
          <span className="inline-flex items-center gap-2 tabular-nums">
            {dot("bg-warn-dot")}
            <span>来源变更提醒</span>
            <span className="font-mono font-normal text-muted-foreground">
              {issues.length}
            </span>
          </span>
        </div>
        <div className="divide-y divide-border-subtle/80">
          {issues.map((issue) => (
            <div
              key={`${issue.page}:${issue.claimId}:${issue.kind}`}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge
                  variant={
                    issue.kind === "unresolved" ? "destructive" : "warning"
                  }
                >
                  {H.ic(
                    issue.kind === "unresolved"
                      ? L.ShieldAlert
                      : L.AlertTriangle,
                    11,
                  )}
                  {issue.kind === "unresolved" ? "引用失效" : "来源已变更"}
                </Badge>
                <span className="text-[13px] font-medium text-foreground">
                  {titleMap.get(Md.normalizeWikiPath(issue.page)) ?? issue.page}
                </span>
                {issue.resources.map((res) => {
                  const r = Md.resolveSourceReference(res, sourceMap);
                  return (
                    <span
                      key={res}
                      className="rounded-[6px] border border-border-subtle bg-surface-subtle/70 px-1.5 py-0.5 font-mono text-[12px] text-text-secondary"
                    >
                      {r.name}
                      {r.detail ? ` · ${r.detail}` : ""}
                    </span>
                  );
                })}
              </div>
              {b(
                <>{H.ic(L.ExternalLink, 12)}去排查</>,
                () => goWiki(issue.page, true),
                "outline",
                "xs",
                "bg-surface",
              )}
            </div>
          ))}
        </div>
      </section>
    );

    const healthBody =
      section !== "quality" ? null : initialLoading &&
        claimsData === null &&
        !pages.length ? (
        <div className="divide-y divide-border-subtle px-6">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-4 py-3.5"
            >
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3 w-28" />
              </div>
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      ) : !healthRows.length ? (
        <PageState
          className="min-h-72"
          icon={H.ic(L.ListChecks, 21)}
          title="尚无知识文档"
          description="上传本地文档、添加网页或配置数据源连接以更新知识库"
        >
          {sourceStats.ready > 0
            ? b("查看更新记录", goJobs, "default", "sm")
            : b(
                KB_VIEW_LABELS.sources,
                () => onNavigateSection("sources"),
                "default",
                "sm",
              )}
          {canReadSync &&
            b(
              KB_VIEW_LABELS.sync,
              () => onNavigateSection("sync"),
              "outline",
              "sm",
            )}
        </PageState>
      ) : !filteredHealth.length ? (
        emptyBox(
          "当前筛选条件下暂无文档。",
          undefined,
          b(`查看全部 ${healthRows.length} 篇文档`, () =>
            set({ health: "all" }),
          ),
          "gap-2 py-10",
        )
      ) : (
        <Tbl.Table className="table-fixed">
          {tHeads([
            ["文档", "first:pl-6"],
            ...(totalHealthClaims > 0
              ? ([["引用依据", "w-[104px] whitespace-nowrap"]] as Array<
                  [string, string?]
                >)
              : []),
            ...(totalHealthSources > 0
              ? ([["关联资料", "w-[104px] whitespace-nowrap"]] as Array<
                  [string, string?]
                >)
              : []),
            ["状态", "w-[140px] whitespace-nowrap"],
            ["操作", "w-[100px] text-right whitespace-nowrap last:pr-6"],
          ])}
          <Tbl.TableBody>
            {filteredHealth.map((row) => {
              const needsAction =
                row.state === "drift" ||
                row.state === "expired" ||
                row.state === "draft" ||
                row.state === "unverified";
              const actLabel =
                row.state === "drift"
                  ? "去排查"
                  : row.state === "expired"
                    ? "去复核"
                    : row.state === "draft"
                      ? "审阅草稿"
                      : "去核验";
              return (
                <Tbl.TableRow
                  key={row.path}
                  {...rowNav(() => goWiki(row.path, row.state === "drift"))}
                  className={cn(
                    "group",
                    C.row,
                    "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                  )}
                >
                  <Td className="first:pl-6">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {H.ic(L.FileText, 14, "shrink-0 text-muted-foreground")}
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-[13px] font-medium text-foreground [overflow-wrap:anywhere]">
                          {row.title}
                        </div>
                        <div className="truncate font-mono text-[12px] text-muted-foreground">
                          {row.path}
                        </div>
                      </div>
                    </div>
                  </Td>
                  {totalHealthClaims > 0 && (
                    <Td className={cn(C.monoLg, "text-foreground")}>
                      {row.claimCount > 0 ? `${row.claimCount} 条` : "—"}
                    </Td>
                  )}
                  {totalHealthSources > 0 && (
                    <Td className={cn(C.monoLg, "text-text-secondary")}>
                      {row.sourceCount > 0 ? `${row.sourceCount} 份` : "—"}
                    </Td>
                  )}
                  <Td className="whitespace-nowrap">
                    {row.state === "verified" ? (
                      dotText("bg-ok-dot", "已核验")
                    ) : (
                      <Badge
                        variant={
                          row.state === "historical" ||
                          row.state === "unverified"
                            ? "secondary"
                            : row.state === "draft"
                              ? "accent"
                              : "warning"
                        }
                      >
                        {healthLabels[row.state]}
                        {row.issueCount > 0 ? ` ${row.issueCount}` : ""}
                      </Badge>
                    )}
                    {row.staleAfterMs !== undefined && (
                      <div className="mt-1 font-mono text-[12px] tabular-nums text-muted-foreground">
                        {new Date(row.staleAfterMs).toISOString().slice(0, 10)}
                      </div>
                    )}
                  </Td>
                  <Td
                    className="text-right whitespace-nowrap last:pr-6"
                    onClick={
                      needsAction ? (e) => e.stopPropagation() : undefined
                    }
                  >
                    {needsAction
                      ? b(
                          <>
                            {actLabel}
                            {H.ic(L.ArrowRight, 12)}
                          </>,
                          () => goWiki(row.path, row.state === "drift"),
                          "ghost",
                          "xs",
                          "h-7 px-2 text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                        )
                      : H.ic(
                          L.ChevronRight,
                          14,
                          "ml-auto text-muted-foreground transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground motion-reduce:transition-none",
                        )}
                  </Td>
                </Tbl.TableRow>
              );
            })}
          </Tbl.TableBody>
        </Tbl.Table>
      );

    return (
      <PageShell>
        <PageHeader
          icon={H.ic(sectionIcon, 16)}
          title={title}
          count={
            section === "jobs"
              ? jobs.length > 0
                ? jobs.length
                : undefined
              : section === "quality"
                ? healthRows.length > 0
                  ? healthRows.length
                  : undefined
                : undefined
          }
          meta={kb.name}
          actions={
            <>
              {refreshBtn("刷新" + title, () => {
                refreshAll();
                bump("feedback", "proposal", "faq", "lint");
                onBadgesChanged?.();
              })}
              {section === "jobs" &&
                canCompile &&
                !hasActiveJobs &&
                (jobs.length > 0 || initialLoading || Boolean(p.jobId)) &&
                b(
                  <>
                    {compiling ? spin(13) : H.ic(L.Play, 13)}
                    {compiling ? "启动中..." : "立即更新"}
                  </>,
                  () => void handleTriggerCompile("jobs"),
                  "default",
                  "sm",
                  undefined,
                  compiling,
                )}
              {section === "review" &&
                canGovern &&
                b(
                  <>{H.ic(L.ArrowLeftRight, 13)}事实纠偏</>,
                  () => set({ factSweep: true }),
                  "outline",
                  "sm",
                  undefined,
                  !pages.length,
                )}
            </>
          }
        />
        {pollFailed && (
          <div role="status" className={C.ban}>
            <span className="inline-flex items-center gap-2">
              {dot("bg-warn-dot")}
              暂时无法更新任务进度，正在自动重试。
            </span>
            {b("立即刷新", () => refreshAll())}
          </div>
        )}
        {section === "jobs" &&
          !jobsAccessBlocked &&
          missingDetailJobIds.length > 0 && (
            <div role="alert" className={C.ban}>
              <span className="inline-flex items-center gap-2">
                {dot("bg-warn-dot")}
                部分任务详情已不存在或不可用，已停止自动轮询。
              </span>
              {b("手动刷新", () => refreshAll())}
            </div>
          )}
        {section === "jobs" && jobs.length > 0 && (
          <PageToolbar
            left={
              <span className="tabular-nums text-text-secondary">
                {sourcesLoading ? "—" : sourceStats.ready} 份就绪资料 ·{" "}
                {pagesLoading ? "—" : pages.length} 篇文档
                {!sourcesLoading && !pagesLoading && pendingCompile.needed && (
                  <span className="ml-3 font-medium text-warn">
                    {pendingCompile.n} 份待更新
                  </span>
                )}
              </span>
            }
            right={
              pages.length > 0
                ? b("阅读文档", () => onNavigateSection("wiki"))
                : undefined
            }
          />
        )}
        {section === "exchange" ? (
          <PageSettingBody className="max-w-[960px] gap-5 px-6 py-6">
            {p.children}
            <div className={cn(C.card, "[&>section]:border-b-0")}>
              <KbOkfMigrationPanel
                config={config}
                kbId={kb.id}
                canPreview={canUpdateKb}
                onNavigateWiki={(path) => goWiki(path, false)}
                onNotify={onNotify}
              />
            </div>
            <div className={cn(C.card, "[&>section]:border-b-0")}>
              <KbPatternFederationPanel
                config={config}
                kbId={kb.id}
                pages={pages}
                kbs={p.kbs ?? []}
                canPreviewPull={canUpdateKb}
                onNotify={onNotify}
              />
            </div>
          </PageSettingBody>
        ) : (
          <ScrollArea
            className={cn(
              "min-h-0 flex-1",
              (section === "quality" && pages.length > 0) ||
                (section === "jobs" && jobs.length > 0)
                ? "bg-surface-subtle/35"
                : "bg-surface",
            )}
          >
            <div className="flex w-full flex-col">
              {p.jobId && !jobsQuery.isPending && (
                <div className={C.ban}>
                  <span className="min-w-0 truncate">
                    {selectedJob ? "任务详情" : "未找到关联任务"} · {p.jobId}
                  </span>
                  {b("返回全部任务", goJobs)}
                </div>
              )}
              {section === "jobs" &&
                (pipelineCard || (!p.jobId && historyPanel)) && (
                  <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-6 py-5">
                    {pipelineCard}
                    {!p.jobId && historyPanel}
                  </div>
                )}
              {section === "jobs" &&
                !p.jobId &&
                !jobs.length &&
                (initialLoading ? (
                  <PageLoading label="正在加载更新记录" />
                ) : (
                  <PageState
                    className="min-h-72"
                    icon={H.ic(L.Hammer, 21)}
                    title="暂无更新记录"
                    description={
                      sourceStats.ready
                        ? `已有 ${sourceStats.ready} 份就绪资料。立即更新即可解析并融入知识库，并在此实时追踪进度。`
                        : "添加本地文件、网页链接或连接外部数据源后，可在此触发更新并查看历史记录。"
                    }
                  >
                    {canCompile &&
                      !hasActiveJobs &&
                      b(
                        <>
                          {compiling ? spin(13) : H.ic(L.Play, 13)}
                          {compiling ? "启动中..." : "立即更新"}
                        </>,
                        () => void handleTriggerCompile("jobs"),
                        "default",
                        "sm",
                        undefined,
                        compiling,
                      )}
                    {b(
                      KB_VIEW_LABELS.sources,
                      () => onNavigateSection("sources"),
                      canCompile && !hasActiveJobs ? "outline" : "default",
                      "sm",
                    )}
                  </PageState>
                ))}
              {section === "review" && (
                <KbProposalQueue
                  {...qBase}
                  canWritePages={canGovern}
                  refreshSignal={s.sig.proposal}
                  pageTitleMap={titleMap}
                  selectedProposalId={p.selectedProposalId}
                  onSelectProposalId={p.onSelectProposalId}
                  onOpenScenarioPage={p.onOpenScenarioPage}
                  onNavigateWiki={(path) => goWiki(path, false)}
                  onOpenCountChange={onOpenProposalCountChange}
                  onProposalApplied={() => {
                    bump("lint");
                    void invalidateKbData(
                      queryClient,
                      config,
                      kb.id,
                      kb.workspaceId,
                    );
                  }}
                />
              )}
              {section === "feedback" && (
                <KbFeedbackQueue
                  {...qBase}
                  canGovern={canGovern}
                  refreshSignal={s.sig.feedback}
                  pageTitleMap={titleMap}
                  highlightFeedbackId={p.highlightFeedbackId}
                  onNavigateWiki={goWiki}
                  onFeedbackUpdated={onBadgesChanged}
                  onFaqCreated={() => onNavigateSection("faq")}
                  onKbAccessDenied={onKbAccessDenied}
                />
              )}
              {section === "faq" && (
                <KbFaqManager
                  {...qBase}
                  canWritePages={canGovern}
                  refreshSignal={s.sig.faq}
                  onNavigateWiki={(path) => goWiki(path, false)}
                  onKbAccessDenied={onKbAccessDenied}
                />
              )}
              {section === "quality" && !pages.length && healthBody}
              {section === "quality" && !!pages.length && (
                <div className={C.canvas}>
                  <div
                    className={cn(
                      C.card,
                      "[&>section:last-child]:border-b-0 [&>div[role=alert]:last-child]:border-b-0 [&>div[role=alert]:last-child]:p-0 [&>div[role=alert]:last-child>div]:max-w-none [&>div[role=alert]:last-child>div]:rounded-none [&>div[role=alert]:last-child>div]:border-0 [&>div[role=alert]:last-child>div]:bg-surface",
                    )}
                  >
                    <KbLintHealth
                      {...qBase}
                      refreshSignal={s.sig.lint}
                      pageTitleMap={titleMap}
                      onNavigateWiki={(path) => goWiki(path, false)}
                    />
                  </div>
                  {issuesPanel}
                  <section className={cn(C.card, "flex flex-col")}>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-surface px-6 py-3">
                      <div className="flex items-center gap-2.5">
                        <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                          文档核验
                        </h2>
                        {attentionHealthCount > 0 ? (
                          <span className="inline-flex items-center gap-1.5 font-mono text-[12px] tabular-nums text-muted-foreground">
                            {dot("bg-warn-dot")}
                            <span className="font-medium text-text-secondary">
                              {attentionHealthCount} 篇待处理
                            </span>
                            {totalHealthClaims > 0 && (
                              <span>· {totalHealthClaims} 条依据</span>
                            )}
                          </span>
                        ) : totalHealthClaims > 0 ? (
                          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                            {totalHealthClaims} 条依据
                          </span>
                        ) : null}
                      </div>
                      {showHealthFilter && (
                        <div className="flex items-center gap-2">
                          {sel(
                            healthOpts,
                            s.health,
                            (health) => set({ health }),
                            "按状态筛选文档",
                            "h-8 w-[136px] bg-surface text-[13px]",
                          )}
                        </div>
                      )}
                    </div>
                    {healthBody}
                  </section>
                </div>
              )}
            </div>
          </ScrollArea>
        )}

        {section === "review" && (
          <KbFactSweepDialog
            open={s.factSweep}
            onOpenChange={(factSweep) => set({ factSweep })}
            {...qBase}
            pages={pages}
            onProposalsCreated={() => {
              bump("proposal", "lint");
              onBadgesChanged?.();
            }}
          />
        )}
      </PageShell>
    );
  }

  const totalSourceCount = sources.length + rawFiles.length;
  const isEmptyKb =
    !initialLoading && !sources.length && !rawFiles.length && !p.connectionId;
  const sourcesShowCanvas = !(initialLoading && !sources.length) && !isEmptyKb;
  const showSourcesToolbar =
    sourcesShowCanvas &&
    (totalSourceCount > 5 || Boolean(s.query) || s.channel !== "all");
  const filteredRaw =
    s.channel === "all" || s.channel === "raw"
      ? rawFiles.filter((f) =>
          `${f.title} ${f.path}`
            .toLowerCase()
            .includes(s.query.trim().toLowerCase()),
        )
      : [];
  const currentSourceId = s.drawerSource?.id ?? s.drawerRaw;
  const pagesBySource = new Map<string, T.OkfPageSummary[]>();
  for (const page of pages) {
    const ids = new Set(
      page.sources.map(
        (ref) => Md.resolveSourceReference(ref.resource, sourceMap).sourceId,
      ),
    );
    for (const id of ids) {
      if (!id) continue;
      const list = pagesBySource.get(id) ?? [];
      list.push(page);
      pagesBySource.set(id, list);
    }
  }

  const showPendingBannerCompile =
    sourcesShowCanvas &&
    activeJobs.length === 0 &&
    pendingCompile.needed &&
    canCompile;

  const sourcesBanner =
    activeJobs.length > 0 ? (
      <div
        className={
          sourcesShowCanvas
            ? "flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-subtle bg-surface-subtle/80 px-4 py-2.5 text-[13px]"
            : C.ban
        }
      >
        <div className="flex items-center gap-2 tabular-nums text-foreground">
          {spin(13)}
          <span className="font-medium">
            更新进行中（{Md.localizeJobStatus(activeJobs[0].status)} ·{" "}
            {Math.round(activeJobs[0].progress)}%）
          </span>
        </div>
        {b(
          <>查看进度{H.ic(L.ArrowRight, 12)}</>,
          goJobs,
          "ghost",
          "xs",
          "h-7 px-2 text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
        )}
      </div>
    ) : pendingCompile.needed ? (
      <div
        className={
          sourcesShowCanvas
            ? "flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-subtle bg-surface-subtle/80 px-4 py-2.5 text-[13px]"
            : C.ban
        }
      >
        <div className="flex items-center gap-2 tabular-nums text-text-secondary">
          {dot("bg-warn-dot")}
          <span>
            {pendingCompile.uncompiled
              ? `已有 ${sourceStats.ready} 份就绪资料尚未融入知识库`
              : `有 ${pendingCompile.n} 份新增或已更新资料待融入知识库`}
          </span>
        </div>
        {canCompile
          ? b(
              <>
                {compiling ? spin(12) : H.ic(L.Play, 12)}
                {compiling ? "启动中..." : "立即更新"}
              </>,
              () => void handleTriggerCompile("sources"),
              "outline",
              "xs",
              "h-7 bg-surface px-2.5 text-foreground",
              compiling,
            )
          : b(
              <>查看更新记录{H.ic(L.ArrowRight, 12)}</>,
              goJobs,
              "ghost",
              "xs",
              "h-7 px-2 text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
            )}
      </div>
    ) : null;

  const sourcesToolbarRight = (
    <div className="flex items-center gap-2.5 whitespace-nowrap font-mono text-[12px] tabular-nums text-muted-foreground">
      {sources.length > 0 && (
        <>
          <span className="inline-flex items-center gap-1.5">
            {dot(
              sourceStats.ready === sources.length
                ? "bg-ok-dot"
                : "bg-warn-dot",
            )}
            {sourceStats.ready}/{sources.length} 已就绪
          </span>
          {sourceStats.chars > 0 && (
            <span>· {Md.formatCompactCharCount(sourceStats.chars)}</span>
          )}
        </>
      )}
    </div>
  );

  const relatedCell = (id: string) => {
    const pages = pagesBySource.get(id) ?? [];
    return (
      <Td className="text-[12px] tabular-nums text-muted-foreground @max-[820px]/sources:hidden">
        {pages.length === 1 ? (
          <Button
            size="xs"
            variant="link"
            className="h-auto px-0"
            title={pages[0].title}
            onClick={(e) => {
              e.stopPropagation();
              goWiki(pages[0].path);
            }}
          >
            1 篇 {H.ic(L.ArrowUpRight)}
          </Button>
        ) : pages.length ? (
          `${pages.length} 篇`
        ) : (
          "未引用"
        )}
      </Td>
    );
  };

  const sourcesToolbar = showSourcesToolbar ? (
    <PageToolbar
      left={
        <>
          <InputGroup className="h-8 w-[240px] bg-surface">
            {H.ic(L.Search, 13, "shrink-0 text-muted-foreground")}
            <Input
              aria-label="筛选原始资料"
              className="text-[13px]"
              value={s.query}
              onValueChange={(query) => set({ query })}
              placeholder="搜索资料名称或文件名..."
            />
            <InputClear aria-label="清空资料筛选">{H.ic(L.X, 11)}</InputClear>
          </InputGroup>
          {sel(
            rawFiles.length
              ? CHANNELS
              : CHANNELS.filter((c) => c.value !== "raw"),
            s.channel,
            (channel) => set({ channel }),
            "按来源渠道筛选资料",
            "h-8 w-[136px] bg-surface text-[13px]",
          )}
        </>
      }
      right={sourcesToolbarRight}
    />
  ) : null;

  const sourcesMain =
    initialLoading && !sources.length ? (
      <PageLoading label="正在加载资料与文件" />
    ) : isEmptyKb ? (
      <PageState
        className="min-h-72"
        icon={H.ic(L.Database, 21)}
        title="当前知识库暂无资料"
        description="上传本地文档（Markdown、PDF、Word、Excel、PPT）或添加网页链接，系统会自动解析并融入知识库。"
      >
        {canWriteSource && (
          <>
            {b(
              <>
                {H.ic(L.Upload, 13)}
                上传文件
              </>,
              () => {
                resetUploadDialog();
                setUploadOpen(true);
              },
              "default",
              "sm",
            )}
            {b(
              <>
                {H.ic(L.Link2, 13)}
                添加网页
              </>,
              () => {
                setUrlError(null);
                setUrlOpen(true);
              },
              "outline",
              "sm",
            )}
          </>
        )}
        {b(
          <>
            数据源连接
            {H.ic(L.ArrowRight, 12)}
          </>,
          () => onNavigateSection("sync"),
          "link",
          "sm",
          "h-8 px-1.5 text-[13px]",
        )}
      </PageState>
    ) : (
      <div className={C.canvas}>
        {sourcesBanner}
        <div className={cn(C.card, "@container/sources")}>
          {!filteredSources.length && !filteredRaw.length ? (
            emptyBox(
              "未找到匹配的资料。",
              undefined,
              b("重置筛选", () => set({ query: "", channel: "all" })),
              "py-14",
            )
          ) : (
            <Tbl.Table className="table-fixed">
              {tHeads([
                ["资料名称", "first:pl-5"],
                ["来源渠道", "w-[104px] whitespace-nowrap"],
                [
                  "原文规模",
                  "w-[136px] whitespace-nowrap @max-[820px]/sources:hidden",
                ],
                [
                  "关联文档",
                  "w-[100px] whitespace-nowrap @max-[820px]/sources:hidden",
                ],
                ["解析状态", "w-[96px] whitespace-nowrap"],
                [
                  "最近更新",
                  cn(
                    "w-[112px] whitespace-nowrap",
                    !canWriteSource && "last:pr-5",
                  ),
                ],
                ...(canWriteSource
                  ? ([
                      [
                        "操作",
                        "w-[64px] text-right whitespace-nowrap last:pr-5",
                      ],
                    ] as Array<[string, string?]>)
                  : []),
              ])}
              <Tbl.TableBody>
                {filteredSources.map((src) => {
                  const fmt = Ch.getSourceFormatMeta(src);
                  const sub = Ch.formatSourceSubtitle(src);
                  const chunks = Ch.getNumericMeta(src, "chunkCount");
                  const chars = Ch.getNumericMeta(src, "char_count");
                  const [stTxt, stDot] =
                    src.status === "ready"
                      ? ["text-text-secondary", "bg-ok-dot"]
                      : src.status === "error"
                        ? ["font-medium text-err", "bg-err-dot"]
                        : ["font-medium text-warn", "bg-warn-dot"];
                  return (
                    <Tbl.TableRow
                      key={src.id}
                      {...rowNav(() => set({ drawerSource: src }))}
                      className={cn(
                        "group h-[52px]",
                        C.row,
                        "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                      )}
                    >
                      <Td className="min-w-0 first:pl-5">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className={C.fmt}>{fmt.label}</span>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium text-foreground">
                              {src.name}
                            </div>
                            {sub && sub !== src.name && (
                              <div
                                className="truncate font-mono text-[12px] text-muted-foreground"
                                title={sub}
                              >
                                {sub}
                              </div>
                            )}
                            {src.error && (
                              <div className="truncate text-[12px] text-err">
                                {src.error}
                              </div>
                            )}
                          </div>
                        </div>
                      </Td>
                      <Td className="whitespace-nowrap text-[12px] text-muted-foreground">
                        {displaySourceChannel(src)}
                      </Td>
                      <Td
                        className={cn(
                          C.mono,
                          "text-text-secondary @max-[820px]/sources:hidden",
                        )}
                      >
                        {chars > 0 ? (
                          <span>
                            <strong className="font-medium text-foreground">
                              {Md.formatCompactCharCount(chars)}
                            </strong>
                            {chunks > 0 ? ` · ${chunks} 段` : ""}
                          </span>
                        ) : chunks > 0 ? (
                          <span>{chunks} 段</span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </Td>
                      {relatedCell(src.id)}
                      <Td className="whitespace-nowrap">
                        {dotText(
                          stDot,
                          Md.localizeSourceStatus(src.status),
                          stTxt,
                        )}
                      </Td>
                      <Td
                        className={cn(
                          C.mono,
                          "text-muted-foreground",
                          !canWriteSource && "last:pr-5",
                        )}
                      >
                        {Md.formatRelativeTime(
                          src.lastSyncedAt ?? src.updatedAt,
                        )}
                      </Td>
                      {canWriteSource && (
                        <Td
                          className="text-right whitespace-nowrap last:pr-5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`删除资料 ${src.name}`}
                            className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err"
                            onClick={() => setPendingDelete(src)}
                          >
                            {H.ic(L.Trash2, 13)}
                          </Button>
                        </Td>
                      )}
                    </Tbl.TableRow>
                  );
                })}
                {filteredRaw.map((file) => (
                  <Tbl.TableRow
                    key={file.path}
                    {...rowNav(() => set({ drawerRaw: file.path }))}
                    className={cn(
                      C.row,
                      "h-[52px] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                    )}
                  >
                    <Td className="min-w-0 first:pl-5">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={C.fmt}>MD</span>
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-foreground">
                            {file.title}
                          </div>
                          <div className="truncate font-mono text-[12px] text-muted-foreground">
                            {file.path}
                          </div>
                        </div>
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap text-[12px] text-muted-foreground">
                      知识包
                    </Td>
                    <Td className="whitespace-nowrap text-[12px] text-muted-foreground @max-[820px]/sources:hidden">
                      Markdown
                    </Td>
                    {relatedCell(file.path)}
                    <Td className="whitespace-nowrap text-[12px] text-text-secondary">
                      只读原文
                    </Td>
                    <Td
                      className={cn(
                        "whitespace-nowrap font-mono text-[12px] text-muted-foreground",
                        !canWriteSource && "last:pr-5",
                      )}
                    >
                      —
                    </Td>
                    {canWriteSource && <Td className="last:pr-5" />}
                  </Tbl.TableRow>
                ))}
              </Tbl.TableBody>
            </Tbl.Table>
          )}
        </div>
      </div>
    );

  const drawerAllowed = !sourcesBlocked && !jobsAccessBlocked && !allBlocked;
  const effectiveSourceId = drawerAllowed ? currentSourceId : null;
  const effectiveDrawerSource = drawerAllowed ? s.drawerSource : null;

  return (
    <PageShell>
      <PageHeader
        icon={H.ic(L.Database, 16)}
        title={KB_VIEW_LABELS.sources}
        count={totalSourceCount > 0 ? totalSourceCount : undefined}
        meta={
          !showSourcesToolbar && sources.length > 0
            ? sourcesToolbarRight
            : kb.name
        }
        actions={
          <>
            {refreshBtn("刷新资料与文件", () => refreshAll())}
            {canCompile &&
              sources.length > 0 &&
              !showPendingBannerCompile &&
              b(
                <>
                  {compiling ? spin(13) : H.ic(L.Play, 13)}
                  {compiling ? "启动中..." : "立即更新"}
                </>,
                () => void handleTriggerCompile("sources"),
                "outline",
                "sm",
                undefined,
                compiling || activeJobs.length > 0,
              )}
            {canWriteSource &&
              !isEmptyKb &&
              b(
                <>
                  {H.ic(L.Link2, 13)}
                  添加网页
                </>,
                () => {
                  setUrlError(null);
                  setUrlOpen(true);
                },
                "outline",
                "sm",
              )}
            {canWriteSource &&
              !isEmptyKb &&
              b(
                <>
                  {H.ic(L.Upload, 13)}
                  上传文件
                </>,
                () => {
                  resetUploadDialog();
                  setUploadOpen(true);
                },
                "default",
                "sm",
              )}
          </>
        }
      />
      {pollFailed && (
        <div role="status" className={C.ban}>
          <span className="inline-flex items-center gap-2">
            {dot("bg-warn-dot")}
            暂时无法更新任务进度，正在自动重试。
          </span>
          {b("立即刷新", () => refreshAll())}
        </div>
      )}
      {p.connectionId && (
        <div className={C.ban}>
          <span className="tabular-nums">
            仅查看所选连接的原始资料 · {filteredSources.length} 份
          </span>
          {b("查看全部资料", () => onNavigateSection("sources"))}
        </div>
      )}
      {sourcesToolbar}
      {!sourcesShowCanvas && sourcesBanner}
      <ScrollArea
        className={cn(
          "min-h-0 flex-1",
          sourcesShowCanvas ? "bg-surface-subtle/35" : "bg-surface",
        )}
      >
        {sourcesMain}
      </ScrollArea>

      <Ch.SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={effectiveSourceId}
        relatedPages={
          effectiveSourceId ? pagesBySource.get(effectiveSourceId) : undefined
        }
        onOpenPage={goWiki}
        onKbAccessDenied={onKbAccessDenied}
        initialSource={effectiveDrawerSource}
        onClose={() => set({ drawerSource: null, drawerRaw: null })}
      />

      <Dialog
        open={uploadOpen}
        onOpenChange={(open) => {
          if (uploading) return;
          setUploadOpen(open);
          if (!open) resetUploadDialog();
        }}
      >
        <DialogBackdrop />
        <DialogContent className="max-w-xl">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <DialogTitle>上传文件</DialogTitle>
              <DialogDescription>
                支持 Markdown、PDF、Word、Excel、PPT、CSV、JSON 与 HTML
                文件，可一次选择多份。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭上传文件弹窗"
              disabled={uploading}
              className={buttonVariants({
                variant: "ghost",
                size: "icon-sm",
              })}
            >
              <L.X size={15} aria-hidden />
            </DialogClose>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={SOURCE_ACCEPT}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div
            role="button"
            tabIndex={0}
            aria-label="点击或拖拽文件到此上传"
            onClick={() => {
              if (!uploading) fileInputRef.current?.click();
            }}
            onKeyDown={(e) => {
              if (!uploading && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading && !dragActive) setDragActive(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              if (dragActive) setDragActive(false);
            }}
            onDrop={onDropFiles}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[12px] border border-dashed px-5 py-8 text-center outline-none transition-[border-color,background-color] duration-[160ms] ease-[var(--ease-out)] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]",
              dragActive
                ? "border-foreground/40 bg-surface-subtle"
                : "border-[var(--border-control)] bg-surface-subtle/50 [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle",
              uploading && "pointer-events-none opacity-60",
            )}
          >
            <div className="flex size-10 items-center justify-center rounded-[10px] border border-border-subtle bg-surface text-muted-foreground">
              {H.ic(L.UploadCloud, 18)}
            </div>
            <div className="text-[13px] font-medium text-foreground">
              点击选择文件，或拖拽文件至此
            </div>
            <div className="font-mono text-[12px] text-muted-foreground">
              .md · .txt · .pdf · .docx · .xlsx · .pptx · .csv · .json · .html
            </div>
          </div>
          {selectedFiles.length > 0 && (
            <div className="max-h-48 divide-y divide-border-subtle overflow-y-auto rounded-[12px] border border-border-subtle bg-surface">
              {selectedFiles.map((file, idx) => (
                <div
                  key={`${file.name}:${file.size}:${file.lastModified}`}
                  className="flex items-center gap-3 px-3.5 py-2.5"
                >
                  {H.ic(L.FileText, 14, "shrink-0 text-muted-foreground")}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-foreground">
                      {file.name}
                    </div>
                    <div className="font-mono text-[12px] tabular-nums text-muted-foreground">
                      {formatFileSize(file.size)}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={uploading}
                    aria-label={`移除文件 ${file.name}`}
                    onClick={() =>
                      setSelectedFiles((prev) =>
                        prev.filter((_, i) => i !== idx),
                      )
                    }
                  >
                    {H.ic(L.X, 13)}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {uploadError && (
            <div
              role="alert"
              className="rounded-[8px] border border-err-border bg-err-bg px-3 py-2 text-[13px] text-err"
            >
              {uploadError}
            </div>
          )}
          <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
            <DialogClose
              disabled={uploading}
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[8px] px-3 text-[13px] font-medium text-text-secondary transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground motion-reduce:active:scale-100"
            >
              取消
            </DialogClose>
            <Button
              size="sm"
              disabled={!selectedFiles.length || uploading}
              onClick={() => void handleUploadFiles()}
            >
              {uploading && spin(13)}
              {uploading
                ? `上传中${uploadProgress ? ` (${uploadProgress})` : ""}...`
                : selectedFiles.length > 0
                  ? `开始上传 (${selectedFiles.length})`
                  : "开始上传"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={urlOpen}
        onOpenChange={(open) => {
          if (urlSubmitting) return;
          setUrlOpen(open);
          if (!open) {
            setUrlError(null);
            setUrlValue("");
            setUrlName("");
            setUrlType("url");
          }
        }}
      >
        <DialogBackdrop />
        <DialogContent className="max-w-[480px]">
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => void handleIngestUrl(e)}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <DialogTitle>添加网页</DialogTitle>
                <DialogDescription>
                  输入公开可访问的网页链接或 Git
                  仓库地址，系统将自动抓取并解析内容。
                </DialogDescription>
              </div>
              <DialogClose
                aria-label="关闭添加网页弹窗"
                disabled={urlSubmitting}
                className={buttonVariants({
                  variant: "ghost",
                  size: "icon-sm",
                })}
              >
                <L.X size={15} aria-hidden />
              </DialogClose>
            </div>
            <Field>
              <FieldLabel>来源类型</FieldLabel>
              {sel<"url" | "git">(
                [
                  { value: "url", label: "网页链接" },
                  { value: "git", label: "Git 仓库" },
                ],
                urlType,
                (v) => setUrlType(v),
                "选择来源类型",
                "h-9 w-full bg-surface text-[13px]",
              )}
            </Field>
            <Field>
              <FieldLabel>链接地址</FieldLabel>
              <Input
                type="url"
                required
                autoFocus
                data-autofocus=""
                className="h-9"
                value={urlValue}
                onValueChange={(v) => {
                  setUrlValue(v);
                  if (urlError) setUrlError(null);
                }}
                placeholder={
                  urlType === "git"
                    ? "https://github.com/org/repo.git"
                    : "https://example.com/docs"
                }
              />
            </Field>
            <Field>
              <FieldLabel>标题（可选）</FieldLabel>
              <Input
                type="text"
                className="h-9"
                value={urlName}
                onValueChange={setUrlName}
                placeholder="留空将自动从页面提取"
              />
            </Field>
            {urlError && (
              <div
                role="alert"
                className="rounded-[8px] border border-err-border bg-err-bg px-3 py-2 text-[13px] text-err"
              >
                {urlError}
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
              <DialogClose
                disabled={urlSubmitting}
                className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[8px] px-3 text-[13px] font-medium text-text-secondary transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground motion-reduce:active:scale-100"
              >
                取消
              </DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={!urlValue.trim() || urlSubmitting}
              >
                {urlSubmitting && spin(13)}
                {urlSubmitting ? "添加中..." : "添加资料"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确定删除资料「{pendingDelete?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            删除后将移除该资料及其解析内容，后续更新知识库时不再引用。
          </AlertDialogDescription>
          <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-3">
            <AlertDialogClose disabled={deleting}>取消</AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => void handleDeleteSource()}
            >
              {deleting && spin(13)}
              {deleting ? "删除中..." : "确认删除"}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
