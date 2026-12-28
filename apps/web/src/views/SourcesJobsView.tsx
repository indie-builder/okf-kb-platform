import * as L from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import * as Api from "@/api";
import {
  PageHeader,
  PageShell,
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
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Col from "@/components/ui/collapsible";
import * as Dlg from "@/components/ui/dialog";
import * as DM from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Prog from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Seg from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import * as Tbl from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import * as Md from "@/utils/markdown";

const ExternalSyncPanel = lazy(() =>
  import("@/components/ExternalSyncPanel").then((m) => ({
    default: m.ExternalSyncPanel,
  })),
);

interface SourcesJobsViewProps {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  kbs?: T.KnowledgeBase[];
  section: "sources" | "quality" | "sync" | "jobs";
  focusSync?: boolean;
  highlightFeedbackId?: string | null;
  onNavigateSection?: (next: "sources" | "quality") => void;
  onNavigateQuality?: () => void;
  onNavigateJobs?: () => void;
  onOpenInWiki?: (pagePath: string, openProvenance?: boolean) => void;
  onNavigateWiki?: (path: string, openProvenance?: boolean) => void;
  onCreatePageFromLint?: (targetPath: string) => void;
  onOpenFeedbackCountChange?: (count: number) => void;
  onOpenProposalCountChange?: (count: number) => void;
  onKbUpdated: () => void;
  onBadgesChanged?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type AddTab = "file" | "paste" | "url";
type ChannelFilter =
  | "all"
  | "upload"
  | "git"
  | "url"
  | "feishu"
  | "notion"
  | "github"
  | "gitlab"
  | "lark";
type HealthFilter = "all" | "drift" | "unverified" | "verified";
type CompilerMode = "auto" | "claude-agent-sdk" | "fallback";
type UploadItem = {
  id: string;
  file: File;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
};
type HealthRow = {
  path: string;
  title: string;
  claimCount: number;
  sourceCount: number;
  issueCount: number;
  verified: boolean;
};

const toOpts = <K extends string>(xs: ReadonlyArray<readonly [K, string]>) =>
  xs.map(([value, label]) => ({ value, label }));
const CHANNELS = toOpts<ChannelFilter>([
  ["all", "全部渠道"],
  ["upload", "本地文件"],
  ["url", "网页"],
  ["git", "代码仓库"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["feishu", "飞书"],
  ["lark", "Lark"],
  ["notion", "Notion"],
]);
const COMPILER_MODES = toOpts<CompilerMode>([
  ["auto", "自动选择"],
  ["claude-agent-sdk", "Agent 智能编译"],
  ["fallback", "快速模板编译"],
]);
const COMPILE_SCOPES = toOpts<"incremental" | "full">([
  ["incremental", "增量编译"],
  ["full", "全量重编"],
]);
const DEFAULT_PLATFORMS: Array<{
  id: string;
  title: string;
  subtitle: string;
  category: T.ConnectorPluginCategory;
}> = (
  [
    ["github", "GitHub", "同步代码仓库与文档", "git"],
    ["gitlab", "GitLab", "支持官方与私有部署", "git"],
    ["feishu", "飞书知识库", "直连云文档与知识空间", "docs"],
    ["lark", "Lark 知识库", "同步国际版知识空间", "docs"],
  ] as const
).map(([id, title, subtitle, category]) => ({ id, title, subtitle, category }));
const SHORT_COPY = new Map(DEFAULT_PLATFORMS.map((p) => [p.id, p]));
const ACCEPTED =
  ".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.md,.mdx,.txt,.rst,.json,.yaml,.yml,.toml,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.kt,.sql";
const ACTIVE_JOB = new Set<T.CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);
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
const INIT_ADD = {
  open: false,
  tab: "file" as AddTab,
  pasteName: "",
  pasteContent: "",
  urlValue: "",
  urlName: "",
  customUrlName: false,
};
const INIT = {
  sources: [] as T.DataSource[],
  pages: [] as T.OkfPageSummary[],
  jobs: [] as T.CompileJob[],
  claimsData: null as T.KbClaimsResponse | null,
  plugins: [] as T.ConnectorPluginManifest[],
  extCount: 0,
  feedbackCount: 0,
  proposalCount: 0,
  sig: {
    sync: 0,
    wizard: 0,
    feedback: 0,
    proposal: 0,
    faq: 0,
    lint: 0,
    chunk: 0,
  },
  wizardPluginId: null as string | null,
  loading: true,
  submitting: false,
  compilingMode: null as "incremental" | "full" | null,
  syncingId: null as string | null,
  pendingDelete: null as T.DataSource | null,
  selectedIds: new Set<string>(),
  batchBusy: null as "sync" | "delete" | null,
  drawerSource: null as T.DataSource | null,
  expandedJobs: new Set<string>(),
  query: "",
  channel: "all" as ChannelFilter,
  health: "all" as HealthFilter,
  add: INIT_ADD,
  history: false,
  allHistory: false,
  compileOpts: false,
  factSweep: false,
  batchDel: false,
  drag: false,
  pageDrop: false,
  draftMode: "incremental" as "incremental" | "full",
  draftCompiler: "auto" as CompilerMode,
  draftInstr: "",
  draftMaxPages: "",
  draftForce: false,
  uploadQueue: [] as UploadItem[],
};
type State = typeof INIT;
const reducer = (
  s: State,
  p: Partial<State> | ((x: State) => Partial<State>),
): State => ({ ...s, ...(typeof p === "function" ? p(s) : p) });

const C = {
  row: "cursor-pointer border-[#ECEEF2] outline-none focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
  err: "rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 font-mono break-words whitespace-pre-wrap text-[#B42318]",
  jGrid:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 px-6 py-2.5 text-[12.5px] hover:bg-[#F8FAFC] max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]",
  jHead:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]",
  mono: "whitespace-nowrap font-mono text-[12px] tabular-nums",
  monoLg: "whitespace-nowrap font-mono text-[12.5px] tabular-nums",
  dotRow: "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]",
  ban: "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-6 py-2 text-[12.5px] max-[860px]:px-4",
  drop: "flex flex-col items-center gap-2 rounded-xl border-[1.5px] border-dashed px-6 py-8 text-center transition-[border-color,background-color] duration-150",
  plat: "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
  fmt: "flex h-5 w-8 shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold",
};

const fmtSize = (b: number) =>
  b < 1024
    ? `${b} B`
    : b < 1048576
      ? `${(b / 1024).toFixed(1)} KB`
      : `${(b / 1048576).toFixed(1)} MB`;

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
  if (f === "upload" || f === "url" || f === "git") return s.type === f;
  const p = getProvider(s);
  return f === "notion"
    ? s.type === "notion" || p === "notion"
    : f === "feishu"
      ? p === "feishu" || (s.type === "feishu" && p !== "lark")
      : p === f;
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
      return [
        k,
        {
          path: p.path,
          title: p.title,
          claimCount: 0,
          sourceCount: p.sources.length,
          issueCount: cnt.get(k) ?? 0,
          verified: p.verified.length > 0,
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
    const ver = Boolean(entry.verification?.at || entry.verification?.by);
    const cur = map.get(k);
    if (cur) {
      cur.claimCount = list.length;
      cur.sourceCount = Math.max(cur.sourceCount, bases.size);
      cur.verified ||= ver;
    } else
      map.set(k, {
        path: pp,
        title: titles.get(k) ?? pp,
        claimCount: list.length,
        sourceCount: bases.size,
        issueCount: cnt.get(k) ?? 0,
        verified: ver,
      });
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      b.issueCount - a.issueCount ||
      Number(a.verified) - Number(b.verified) ||
      a.path.localeCompare(b.path),
  );
}

const jobType = (t: T.CompileJob["type"]) =>
  t === "compile" ? "知识编译" : t === "sync" ? "资料同步" : "内容质量校验";
const jobResult = (j: T.CompileJob) =>
  j.status === "complete"
    ? (j.completedPages ?? 0) > 0
      ? `已更新 ${j.completedPages} 篇`
      : "无文档变更"
    : (j.totalPages ?? 0) > 0
      ? `${j.completedPages ?? 0} / ${j.totalPages} 篇文档`
      : `${Math.round(j.progress)}%`;
const mdFile = (s: string) =>
  `${
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || `notes-${Date.now()}`
  }.md`;
const urlLabel = (raw: string) => {
  try {
    const u = new URL(raw.trim());
    const t = u.pathname.split("/").filter(Boolean).pop();
    return t
      ? `${u.host} / ${decodeURIComponent(t).replace(/[-_]+/g, " ")}`
      : u.host;
  } catch {
    return raw.trim();
  }
};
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
const dotText = (c: string, text: ReactNode, cls = "text-[#4B5563]") => (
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
      "flex flex-col items-center gap-2.5 px-6 py-12 text-center text-[13px] text-[#6B7280]",
      cls,
    )}
  >
    <div className={desc ? "text-[13.5px] font-medium text-[#0F0F10]" : ""}>
      {title}
    </div>
    {desc && <p className="m-0 text-[12.5px]">{desc}</p>}
    {action}
  </div>
);
const b = (
  label: ReactNode,
  onClick: () => void,
  v: "default" | "outline" | "ghost" = "outline",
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
const tHeads = (cols: Array<[string, string?]>, first?: ReactNode) => (
  <Tbl.TableHeader className="bg-[#FAFAFB]">
    <Tbl.TableRow className="border-[#EAECEF] hover:bg-[#FAFAFB]">
      {first && (
        <Tbl.TableHead className="w-[44px] pl-6">{first}</Tbl.TableHead>
      )}
      {cols.map(([l, cls]) => (
        <Tbl.TableHead key={l} className={cls}>
          {l}
        </Tbl.TableHead>
      ))}
    </Tbl.TableRow>
  </Tbl.TableHeader>
);
const dlgShell = (
  open: boolean,
  onOpenChange: (o: boolean) => void,
  title: string,
  desc: string,
  closeLabel: string,
  maxW: string,
  body: ReactNode,
) => (
  <Dlg.Dialog open={open} onOpenChange={onOpenChange}>
    <Dlg.DialogBackdrop />
    <Dlg.DialogContent className={maxW}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Dlg.DialogTitle>{title}</Dlg.DialogTitle>
          <Dlg.DialogDescription>{desc}</Dlg.DialogDescription>
        </div>
        <Dlg.DialogClose
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={closeLabel}
              className="text-[#6B7280] hover:text-[#0F0F10]"
            />
          }
        >
          {H.ic(L.X, 15)}
        </Dlg.DialogClose>
      </div>
      {body}
    </Dlg.DialogContent>
  </Dlg.Dialog>
);
const formFoot = (
  submit: string,
  disabled: boolean,
  icon?: ReactNode,
  mt?: string,
) => (
  <div className={cn("flex justify-end gap-2", mt)}>
    <Dlg.DialogClose render={<Button variant="ghost" size="sm" />}>
      取消
    </Dlg.DialogClose>
    <Button type="submit" size="sm" disabled={disabled}>
      {icon}
      {submit}
    </Button>
  </div>
);
const delConfirm = (
  open: boolean,
  onOpenChange: (o: boolean) => void,
  title: string,
  desc: string,
  confirm: string,
  agent: string,
  onOk: () => void,
) => (
  <AD.AlertDialog open={open} onOpenChange={onOpenChange}>
    <AD.AlertDialogBackdrop />
    <AD.AlertDialogContent>
      <AD.AlertDialogTitle>{title}</AD.AlertDialogTitle>
      <AD.AlertDialogDescription>{desc}</AD.AlertDialogDescription>
      <div className="flex justify-end gap-2">
        <AD.AlertDialogClose>取消</AD.AlertDialogClose>
        <AD.AlertDialogClose
          value="confirm"
          destructive
          data-agent-confirm={agent}
          onClick={onOk}
        >
          {confirm}
        </AD.AlertDialogClose>
      </div>
    </AD.AlertDialogContent>
  </AD.AlertDialog>
);

const Td = Tbl.TableCell;

export function SourcesJobsView(p: SourcesJobsViewProps) {
  const {
    config,
    kb,
    onNavigateSection,
    onNavigateQuality,
    onNavigateJobs,
    onOpenInWiki,
    onNavigateWiki,
    onOpenFeedbackCountChange,
    onOpenProposalCountChange,
    onKbUpdated,
    onBadgesChanged,
    onNotify,
  } = p;
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canWrite = hasPermission("source:write");
  const canCompile = hasPermission("compile:run");
  const canSync = hasPermission("sync:manage");
  const canGovern = hasPermission("page:write");

  const isQuality = p.section === "quality" || p.section === "jobs";
  const effectiveFocusSync = Boolean(p.focusSync || p.section === "sync");
  const goQuality = useCallback(
    () =>
      (onNavigateQuality ?? onNavigateJobs)?.() ??
      onNavigateSection?.("quality"),
    [onNavigateQuality, onNavigateJobs, onNavigateSection],
  );
  const goWiki = useCallback(
    (path: string, prov = false) =>
      (onNavigateWiki ?? onOpenInWiki)?.(path, prov),
    [onNavigateWiki, onOpenInWiki],
  );
  const notifyErr = useCallback(
    (err: unknown, fallback: string) =>
      onNotify(err instanceof Error ? err.message : fallback, "error"),
    [onNotify],
  );

  const [s, set] = useReducer(reducer, INIT);
  const lastExt = useRef<number | null>(null);
  const queueRef = useRef<UploadItem[]>([]);
  const activeBatches = useRef(0);
  const dragDepth = useRef(0);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const bump = useCallback(
    (...ks: Array<keyof State["sig"]>) =>
      set((st) => {
        const sig = { ...st.sig };
        for (const k of ks) sig[k] += 1;
        return { sig };
      }),
    [],
  );
  const patchAdd = (patch: Partial<State["add"]>) =>
    set((st) => ({ add: { ...st.add, ...patch } }));
  const setQueue = useCallback((fn: (prev: UploadItem[]) => UploadItem[]) => {
    queueRef.current = fn(queueRef.current);
    set({ uploadQueue: queueRef.current });
  }, []);
  const setAddOpen = (open: boolean) => {
    if (open) patchAdd({ open: true });
    else {
      set({ add: INIT_ADD, drag: false });
      if (!activeBatches.current) setQueue(() => []);
    }
  };
  const openWizard = (wizardPluginId: string | null = null) => {
    set({ wizardPluginId });
    bump("wizard");
  };

  const loadAll = useCallback(async () => {
    set({ loading: true });
    try {
      const [sources, pages, jobs, claimsData, syncRes] = await Promise.all([
        Api.listSources(config, kb.id),
        Api.listPages(config, kb.id).catch((): T.OkfPageSummary[] => []),
        Api.listJobs(config, kb.id),
        Api.getClaims(config, kb.id).catch((): T.KbClaimsResponse => ({
          pages: {},
          issues: [],
        })),
        Api.listSyncConnections(config, kb.id, { page: 1, pageSize: 1 }).catch(
          (): T.SyncConnectionListResponse => ({ connections: [] }),
        ),
      ]);
      const valid = new Set(sources.map((x) => x.id));
      set((st) => {
        const nextSel = st.selectedIds.size
          ? new Set(Array.from(st.selectedIds).filter((id) => valid.has(id)))
          : st.selectedIds;
        return {
          sources,
          pages,
          jobs,
          claimsData,
          extCount: syncRes.pagination?.total ?? syncRes.connections.length,
          selectedIds:
            nextSel.size === st.selectedIds.size ? st.selectedIds : nextSel,
        };
      });
    } catch (err) {
      notifyErr(err, "加载资料与编译状态失败");
    } finally {
      set({ loading: false });
    }
  }, [config, kb.id, notifyErr]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeJobs = useMemo(
    () => s.jobs.filter((j) => ACTIVE_JOB.has(j.status)),
    [s.jobs],
  );
  const activeKey = activeJobs.map((j) => j.id).join(",");
  const activeIds = useRef<string[]>([]);
  activeIds.current = activeJobs.map((j) => j.id);

  useEffect(() => {
    if (!activeKey) return;
    let dead = false;
    let busy = false;
    const poll = async () => {
      const ids = activeIds.current;
      if (dead || busy || document.hidden || !ids.length) return;
      busy = true;
      try {
        const res = await Promise.all(ids.map((id) => Api.getJob(config, id)));
        if (dead) return;
        const map = new Map(res.map((j) => [j.id, j]));
        let done = false;
        set((st) => ({
          jobs: st.jobs.map((j) => {
            const n = map.get(j.id);
            if (!n) return j;
            if (ACTIVE_JOB.has(j.status) && !ACTIVE_JOB.has(n.status))
              done = true;
            return n;
          }),
        }));
        if (done) {
          onKbUpdated();
          onBadgesChanged?.();
          bump("lint");
          const [claimsData, pages] = await Promise.all([
            Api.getClaims(config, kb.id).catch(() => null),
            Api.listPages(config, kb.id).catch(() => null),
          ]);
          if (!dead)
            set({
              ...(claimsData ? { claimsData } : {}),
              ...(pages ? { pages } : {}),
            });
        }
      } catch {
        return;
      } finally {
        busy = false;
      }
    };
    const t = window.setInterval(() => void poll(), 1500);
    const onVis = () => !document.hidden && void poll();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      dead = true;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [activeKey, config, kb.id, onKbUpdated, onBadgesChanged, bump]);

  const filteredSources = useMemo(() => {
    const q = s.query.trim().toLowerCase();
    return s.sources.filter(
      (x) =>
        matchesChannel(x, s.channel) &&
        (!q ||
          `${x.name} ${Ch.getSourceFilename(x) ?? ""} ${x.type} ${getProvider(x)} ${x.uri ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [s.sources, s.query, s.channel]);

  const sourceStats = useMemo(
    () => ({
      ready: s.sources.filter((x) => x.status === "ready").length,
      chars: s.sources.reduce(
        (sum, x) => sum + Ch.getNumericMeta(x, "char_count"),
        0,
      ),
    }),
    [s.sources],
  );

  const pendingCompile = useMemo(() => {
    if (!sourceStats.ready) return { needed: false, uncompiled: false, n: 0 };
    if ((s.pages.length || kb.pageCount || 0) === 0)
      return { needed: true, uncompiled: true, n: sourceStats.ready };
    const latest = s.jobs.reduce((m, j) => {
      const ts =
        j.type === "compile" && j.status === "complete"
          ? Date.parse(j.updatedAt)
          : 0;
      return Number.isFinite(ts) && ts > m ? ts : m;
    }, 0);
    if (!latest) return { needed: false, uncompiled: false, n: 0 };
    const n = s.sources.filter(
      (x) =>
        x.status === "ready" &&
        Date.parse(x.lastSyncedAt ?? x.updatedAt) > latest,
    ).length;
    return { needed: n > 0, uncompiled: false, n };
  }, [sourceStats.ready, s.pages.length, kb.pageCount, s.jobs, s.sources]);

  const sourceMap = useMemo(
    () => Md.buildSourceDisplayMap(s.sources),
    [s.sources],
  );
  const titleMap = useMemo(
    () =>
      new Map(s.pages.map((pg) => [Md.normalizeWikiPath(pg.path), pg.title])),
    [s.pages],
  );
  const issues = useMemo(() => s.claimsData?.issues ?? [], [s.claimsData]);
  const healthRows = useMemo(
    () => buildHealthRows(s.pages, s.claimsData, issues, titleMap),
    [s.pages, s.claimsData, issues, titleMap],
  );
  const filteredHealth = useMemo(
    () =>
      healthRows.filter((r) =>
        s.health === "drift"
          ? r.issueCount > 0
          : s.health === "unverified"
            ? !r.verified
            : s.health === "verified"
              ? r.verified
              : true,
      ),
    [healthRows, s.health],
  );
  const onboardingPlatforms = useMemo(
    () =>
      s.plugins.length
        ? s.plugins.slice(0, 4).map((pl) => {
            const sc = SHORT_COPY.get(pl.id);
            if (sc) return { ...sc, category: pl.category };
            const m = H.getLocalizedPluginMeta(pl);
            return {
              id: pl.id,
              title: m.title,
              subtitle: m.description,
              category: pl.category,
            };
          })
        : DEFAULT_PLATFORMS,
    [s.plugins],
  );

  const toggleIds = (ids: string[], on: boolean) =>
    set((st) => {
      const next = new Set(st.selectedIds);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return { selectedIds: next };
    });

  const runUploadBatch = async (targets: UploadItem[], retry = false) => {
    if (!targets.length) return;
    activeBatches.current += 1;
    set({ submitting: true });
    let ok = 0;
    let fail = 0;
    let cur = 0;
    const patch = (id: string, q: Partial<UploadItem>) =>
      setQueue((prev) => prev.map((e) => (e.id === id ? { ...e, ...q } : e)));
    const worker = async () => {
      while (cur < targets.length) {
        const item = targets[cur++];
        patch(item.id, { status: "uploading", error: undefined });
        try {
          const created = await Api.uploadSourceFile(config, kb.id, item.file);
          ok += 1;
          set((st) => ({ sources: [created, ...st.sources] }));
          patch(item.id, { status: "done", error: undefined });
        } catch (err) {
          fail += 1;
          patch(item.id, {
            status: "error",
            error: err instanceof Error ? err.message : "上传失败",
          });
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(2, targets.length) }, worker),
    );
    if (!(activeBatches.current = Math.max(0, activeBatches.current - 1)))
      set({ submitting: false });
    if (ok > 0) onBadgesChanged?.();
    if (!fail) {
      if (!queueRef.current.some((e) => e.status !== "done")) {
        setQueue(() => []);
        if (s.add.open) setAddOpen(false);
      }
      onNotify(
        `${retry ? "已重新上传并解析" : "已成功上传并解析"} ${ok} 份文件`,
        "success",
      );
    } else
      onNotify(
        ok > 0
          ? `已上传 ${ok} 份文件，${fail} 份失败，可点击重试`
          : `文件上传失败（${fail} 份），可点击重试`,
        "error",
      );
  };

  const handleFileUpload = async (
    files: FileList | null,
    openModal = false,
  ) => {
    if (!files?.length) return;
    if (fileRef.current) fileRef.current.value = "";
    const ts = Date.now().toString(36);
    const items: UploadItem[] = Array.from(files).map((file, i) => ({
      id: `up-${ts}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      status: "pending",
    }));
    setQueue((prev) => [...prev.filter((e) => e.status !== "done"), ...items]);
    if (openModal) patchAdd({ open: true, tab: "file" });
    await runUploadBatch(items);
  };

  const retryUpload = (id: string) => {
    const t = queueRef.current.find((e) => e.id === id && e.status === "error");
    if (!t) return;
    setQueue((prev) =>
      prev.map((e) =>
        e.id === id ? { ...e, status: "pending", error: undefined } : e,
      ),
    );
    void runUploadBatch([t], true);
  };

  const submitJsonSource = async (
    payload: Parameters<typeof Api.createSourceJson>[2],
    okPrefix: string,
    errMsg: string,
  ) => {
    set({ submitting: true });
    try {
      const created = await Api.createSourceJson(config, kb.id, payload);
      set((st) => ({ sources: [created, ...st.sources] }));
      setAddOpen(false);
      onBadgesChanged?.();
      onNotify(`${okPrefix}「${created.name}」`, "success");
    } catch (err) {
      notifyErr(err, errMsg);
    } finally {
      set({ submitting: false });
    }
  };

  const handleSync = async (src: T.DataSource) => {
    set({ syncingId: src.id });
    try {
      const res = await Api.syncSource(config, kb.id, src.id);
      set((st) => ({
        sources: st.sources.map((x) => (x.id === src.id ? res.source : x)),
        ...(st.drawerSource?.id === src.id ? { drawerSource: res.source } : {}),
      }));
      if (s.drawerSource?.id === src.id) bump("chunk");
      const drift = res.driftIssues?.length ?? 0;
      onBadgesChanged?.();
      onNotify(
        drift > 0
          ? `已重新同步「${src.name}」（检测到 ${drift} 项来源变更）`
          : `已重新同步「${src.name}」`,
        drift > 0 ? "info" : "success",
      );
      const claimsData = await Api.getClaims(config, kb.id).catch(() => null);
      if (claimsData) set({ claimsData });
    } catch (err) {
      notifyErr(err, "同步资料失败");
    } finally {
      set({ syncingId: null });
    }
  };

  const handleDelete = async (src: T.DataSource) => {
    try {
      await Api.deleteSource(config, kb.id, src.id);
      set((st) => ({
        sources: st.sources.filter((x) => x.id !== src.id),
        drawerSource: st.drawerSource?.id === src.id ? null : st.drawerSource,
      }));
      toggleIds([src.id], false);
      onBadgesChanged?.();
      onNotify(`已移除资料「${src.name}」`, "info");
    } catch (err) {
      notifyErr(err, "移除资料失败");
    }
  };

  const runBatch = async (mode: "sync" | "delete") => {
    const targets = s.sources.filter((x) => s.selectedIds.has(x.id));
    if (!targets.length) return;
    set({ batchBusy: mode });
    const doneIds = new Set<string>();
    let fail = 0;
    for (const x of targets) {
      try {
        if (mode === "sync") {
          const res = await Api.syncSource(config, kb.id, x.id);
          set((st) => ({
            sources: st.sources.map((y) => (y.id === x.id ? res.source : y)),
          }));
        } else await Api.deleteSource(config, kb.id, x.id);
        doneIds.add(x.id);
      } catch {
        fail += 1;
      }
    }
    if (doneIds.size) {
      if (mode === "delete") {
        set((st) => ({
          sources: st.sources.filter((x) => !doneIds.has(x.id)),
          drawerSource:
            st.drawerSource && doneIds.has(st.drawerSource.id)
              ? null
              : st.drawerSource,
        }));
        toggleIds(Array.from(doneIds), false);
      }
      onBadgesChanged?.();
    }
    set({ batchBusy: null });
    const n = doneIds.size;
    onNotify(
      mode === "sync"
        ? !fail
          ? `已批量重新同步 ${n} 份资料`
          : n > 0
            ? `已重新同步 ${n} 份资料，${fail} 份失败`
            : "批量同步失败，请稍后重试"
        : !fail
          ? `已批量移除 ${n} 份资料`
          : n > 0
            ? `已移除 ${n} 份资料，${fail} 份移除失败`
            : "批量移除失败，请稍后重试",
      fail ? "error" : mode === "sync" ? "success" : "info",
    );
  };

  const handleCompile = async (
    mode: "incremental" | "full",
    opts?: {
      compilerMode?: CompilerMode;
      instructions?: string;
      maxPages?: number;
      force?: boolean;
    },
  ) => {
    set({ compilingMode: mode });
    try {
      const job = await Api.triggerCompile(config, kb.id, {
        mode,
        language: kb.language,
        ...(opts?.compilerMode ? { compilerMode: opts.compilerMode } : {}),
        ...(opts?.instructions?.trim()
          ? { instructions: opts.instructions.trim() }
          : {}),
        ...(opts?.maxPages ? { maxPages: opts.maxPages } : {}),
        ...(opts?.force ? { force: true } : {}),
      });
      set((st) => ({ jobs: [job, ...st.jobs], compileOpts: false }));
      onBadgesChanged?.();
      onNotify(
        mode === "full" ? "已启动全量知识重编译任务" : "已启动增量知识编译任务",
        "success",
      );
    } catch (err) {
      notifyErr(err, "触发编译失败");
    } finally {
      set({ compilingMode: null });
    }
  };

  const onExtCount = useCallback(
    (extCount: number) => {
      set({ extCount });
      if (lastExt.current !== null && lastExt.current !== extCount)
        onBadgesChanged?.();
      lastExt.current = extCount;
    },
    [onBadgesChanged],
  );
  const onFbCount = useCallback(
    (feedbackCount: number) => {
      set({ feedbackCount });
      onOpenFeedbackCountChange?.(feedbackCount);
    },
    [onOpenFeedbackCountChange],
  );
  const onPropCount = useCallback(
    (proposalCount: number) => {
      set({ proposalCount });
      onOpenProposalCountChange?.(proposalCount);
    },
    [onOpenProposalCountChange],
  );

  const refreshBtn = (label: string, onClick: () => void) => (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      disabled={s.loading}
      onClick={onClick}
    >
      {H.ic(L.RefreshCw, 14, s.loading ? "animate-spin" : "")}
    </Button>
  );

  const renderDropZone = (showExtra: boolean) => {
    const done = s.uploadQueue.filter((i) => i.status === "done").length;
    const active = s.uploadQueue.filter(
      (i) => i.status === "uploading" || i.status === "pending",
    ).length;
    return (
      <div className="flex flex-col gap-3">
        <div
          className={cn(
            C.drop,
            s.drag
              ? "border-[#3782FF] bg-[#E6F0FF]/50"
              : "border-[#D1D5DB] bg-[#FAFAFB] hover:border-[#3782FF]/70",
          )}
          onDragOver={(e) => {
            e.preventDefault();
            set({ drag: true });
          }}
          onDragLeave={() => set({ drag: false })}
          onDrop={(e) => {
            e.preventDefault();
            set({ drag: false });
            void handleFileUpload(e.dataTransfer.files);
          }}
        >
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPTED}
            aria-label="选择要上传的本地文件"
            className="sr-only"
            onChange={(e) => void handleFileUpload(e.target.files)}
          />
          <div className="flex size-9 items-center justify-center rounded-lg bg-[#F3F4F6] text-[#4B5563]">
            {active > 0 ? spin(17) : H.ic(L.Upload, 17)}
          </div>
          <div className="text-[13.5px] font-semibold text-[#0F0F10]">
            {active > 0
              ? `正在批量上传 (${done}/${s.uploadQueue.length})...`
              : "拖拽多个文件到此处批量上传"}
          </div>
          <span className="text-[12px] text-[#6B7280]">
            支持多选或拖入 PDF、Word、Excel、PPT、Markdown 及常见源码
          </span>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            {b(
              "选择本地文件",
              () => fileRef.current?.click(),
              showExtra ? "default" : "outline",
              "sm",
              showExtra ? undefined : "bg-white",
            )}
            {showExtra &&
              (
                [
                  ["url", "抓取网页"],
                  ["paste", "粘贴 Markdown"],
                ] as const
              ).map(([tab, label]) => (
                <Button
                  key={tab}
                  variant="outline"
                  size="sm"
                  className="bg-white"
                  onClick={() => patchAdd({ open: true, tab })}
                >
                  {label}
                </Button>
              ))}
          </div>
        </div>
        {s.uploadQueue.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-[#EAECEF] bg-white text-left">
            <div className="flex items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-2 text-[12px]">
              <span className="font-mono tabular-nums text-[#4B5563]">
                上传队列 · {done}/{s.uploadQueue.length} 已完成
              </span>
              {!active && (
                <button
                  type="button"
                  onClick={() => setQueue(() => [])}
                  className="cursor-pointer text-[11.5px] text-[#6B7280] hover:text-[#0F0F10]"
                >
                  清空队列
                </button>
              )}
            </div>
            <div className="max-h-[210px] divide-y divide-[#ECEEF2] overflow-y-auto">
              {s.uploadQueue.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-[#0F0F10]">
                        {item.file.name}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                        {fmtSize(item.file.size)}
                      </span>
                    </div>
                    {item.status === "error" && item.error && (
                      <div className="mt-0.5 truncate text-[11.5px] text-[#B42318]">
                        {item.error}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {item.status === "pending" ? (
                      <span className="text-[11.5px] text-[#6B7280]">
                        等待中
                      </span>
                    ) : item.status === "uploading" ? (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[#1B5FD6]">
                        {spin(11)}上传中
                      </span>
                    ) : item.status === "done" ? (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[#007A33]">
                        {dot("bg-[#00C352]")}已完成
                      </span>
                    ) : (
                      b(
                        <>{H.ic(L.RotateCcw, 10.5)}重试</>,
                        () => retryUpload(item.id),
                        "outline",
                        "xs",
                        "h-6 bg-white px-2 text-[11.5px] text-[#B42318] hover:border-[#FECDCA] hover:bg-[#FEF3F2]",
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (isQuality) {
    const featured = activeJobs[0] ?? s.jobs[0] ?? null;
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
    const totalPending = issues.length + s.feedbackCount + s.proposalCount;
    const alerts = (
      [
        [s.proposalCount, "条待审批提案"],
        [issues.length, "项来源变更"],
        [canGovern ? s.feedbackCount : 0, "条待处理反馈"],
      ] as Array<[number, string]>
    ).filter(([n]) => n > 0);
    const compileBusy = s.compilingMode !== null || activeJobs.length > 0;
    const stepText = featured
      ? Md.localizeJobStep(
          featured.currentStep ?? featured.message,
          featured.status,
        )
      : "";
    const driftCnt = healthRows.filter((r) => r.issueCount > 0).length;
    const verCnt = healthRows.filter((r) => r.verified).length;
    const healthOpts = toOpts<HealthFilter>([
      ["all", `全部 (${healthRows.length})`],
      ["drift", `待更新 (${driftCnt})`],
      ["unverified", `待确认 (${healthRows.length - verCnt})`],
      ["verified", `已确认 (${verCnt})`],
    ]);
    const qBase = { config, kbId: kb.id, onNotify };

    const toolbarLeft =
      s.loading && !s.jobs.length ? (
        <Skeleton className="h-4 w-56" />
      ) : !featured ? (
        <span className="whitespace-nowrap text-[12.5px] text-[#6B7280]">
          最近更新：尚未编译生成文档
        </span>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
          {activeJobs.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-[#1B5FD6]">
              {spin()}正在更新：{Md.localizeJobStatus(featured.status)}（
              <span className="font-mono tabular-nums">{progress}%</span>）
            </span>
          ) : featured.status === "failed" ? (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#B42318]">
              {dot("bg-[#D92D20]")}最近更新：
              <span className="font-mono tabular-nums">
                {Md.formatRelativeTime(featured.updatedAt)}
              </span>
              （更新失败）
            </span>
          ) : (
            <span className="whitespace-nowrap text-[#4B5563]">
              最近更新：
              <span className="font-mono tabular-nums text-[#0F0F10]">
                {Md.formatRelativeTime(featured.updatedAt)}
              </span>
              （{jobResult(featured)}）
            </span>
          )}
          {s.jobs.length > 0 && (
            <>
              <span className="text-[#D1D5DB]" aria-hidden>
                ·
              </span>
              <button
                type="button"
                onClick={() => set({ history: !s.history })}
                className="inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[12.5px] text-[#4B5563] transition-colors hover:bg-[#ECEEF2]/80 hover:text-[#0F0F10]"
              >
                <span>
                  历史记录 (
                  <span className="font-mono tabular-nums">
                    {s.jobs.length}
                  </span>
                  )
                </span>
                {H.ic(
                  L.ChevronRight,
                  13,
                  cn(
                    "text-[#9CA3AF] transition-transform duration-150",
                    s.history && "rotate-90",
                  ),
                )}
              </button>
            </>
          )}
        </div>
      );

    const toolbarRight =
      alerts.length > 0 ? (
        <div className="flex items-center gap-3 whitespace-nowrap text-[12px] font-medium tabular-nums text-[#9A4A00]">
          {alerts.map(([n, label]) => (
            <span key={label} className="inline-flex items-center gap-1.5">
              {dot("bg-[#F59E0B]")}
              {n} {label}
            </span>
          ))}
        </div>
      ) : healthRows.length > 0 ? (
        dotText(
          "bg-[#00C352]",
          <>
            全部{" "}
            <span className="font-mono tabular-nums">{healthRows.length}</span>{" "}
            篇文档正常
          </>,
        )
      ) : (
        <span className="whitespace-nowrap text-[12px] text-[#6B7280]">
          暂无文档
        </span>
      );

    const pipelineCard = featured &&
      (activeJobs.length > 0 || featured.status === "failed") && (
        <section className="flex flex-col gap-3.5 border-b border-[#EAECEF] bg-white px-6 py-4 max-[860px]:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                {jobType(featured.type)}
              </span>
              <Badge
                variant={
                  featured.status === "failed" ? "destructive" : "accent"
                }
              >
                {Md.localizeJobStatus(featured.status)}
              </Badge>
              {stepText &&
                stepText !== Md.localizeJobStatus(featured.status) && (
                  <span className="text-[12.5px] text-[#6B7280]">
                    {stepText}
                  </span>
                )}
            </div>
            <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-[#6B7280]">
              {(featured.totalPages ?? 0) > 0 && (
                <span className="font-medium text-[#0F0F10]">
                  {featured.completedPages ?? 0} / {featured.totalPages} 篇文档
                </span>
              )}
              <span className="font-semibold text-[#0F0F10]">{progress}%</span>
              <span>{Md.formatRelativeTime(featured.updatedAt)}</span>
            </div>
          </div>
          <Prog.Progress value={progress} aria-label="最新编译流水线进度">
            <Prog.ProgressTrack className="h-1.5 bg-[#ECEEF2]">
              <Prog.ProgressIndicator
                className={
                  featured.status === "failed" ? "bg-[#D92D20]" : "bg-[#3782FF]"
                }
              />
            </Prog.ProgressTrack>
          </Prog.Progress>
          <div className="grid grid-cols-4 items-center gap-2 pt-0.5 max-[640px]:grid-cols-2 max-[640px]:gap-3">
            {STAGES.map(([key, label], idx) => {
              const st = stageState(featured, key);
              const prevDone =
                idx > 0 && stageState(featured, STAGES[idx - 1][0]) === "done";
              const cls = {
                done: "font-medium text-[#0F0F10]",
                active: "font-semibold text-[#1B5FD6]",
                failed: "font-semibold text-[#B42318]",
                pending: "text-[#6B7280]",
              }[st];
              return (
                <div key={key} className="flex min-w-0 items-center gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {st === "done" ? (
                      H.ic(L.CheckCircle2, 14, "shrink-0 text-[#00C352]")
                    ) : st === "active" ? (
                      spin(14)
                    ) : st === "failed" ? (
                      H.ic(L.AlertTriangle, 14, "shrink-0 text-[#D92D20]")
                    ) : (
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          prevDone ? "bg-[#3782FF]/40" : "bg-[#D1D5DB]",
                        )}
                        aria-hidden
                      />
                    )}
                    <span className={cn("truncate text-[12.5px]", cls)}>
                      {label}
                    </span>
                  </div>
                  {idx < STAGES.length - 1 && (
                    <div
                      className={cn(
                        "h-px flex-1 max-[640px]:hidden",
                        st === "done" ? "bg-[#9BE8BA]" : "bg-[#ECEEF2]",
                      )}
                      aria-hidden
                    />
                  )}
                </div>
              );
            })}
          </div>
          {featured.error && (
            <div className={cn(C.err, "text-[12px]")}>{featured.error}</div>
          )}
        </section>
      );

    const historyPanel = s.history && s.jobs.length > 0 && (
      <section className="border-b border-[#EAECEF] bg-[#FAFAFB]/60">
        <div className={C.jHead}>
          <span>任务类型</span>
          <span>状态</span>
          <span className="max-[640px]:hidden">变更结果</span>
          <span className="text-right">完成时间</span>
        </div>
        <div className="divide-y divide-[#ECEEF2]">
          {(s.allHistory ? s.jobs : s.jobs.slice(0, 8)).map((job) => {
            const bad = Boolean(job.status === "failed" || job.error);
            const open = s.expandedJobs.has(job.id);
            const cells = (
              <>
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-[#0F0F10]">
                  {bad &&
                    H.ic(
                      L.ChevronRight,
                      13,
                      cn(
                        "shrink-0 text-[#6B7280] transition-transform duration-150",
                        open && "rotate-90",
                      ),
                    )}
                  <span className="truncate">{jobType(job.type)}</span>
                </div>
                <div>
                  {job.status === "complete" ? (
                    dotText("bg-[#00C352]", Md.localizeJobStatus(job.status))
                  ) : (
                    <Badge variant={bad ? "destructive" : "accent"}>
                      {Md.localizeJobStatus(job.status)}
                    </Badge>
                  )}
                </div>
                <div
                  className={cn(C.mono, "text-[#4B5563] max-[640px]:hidden")}
                >
                  {jobResult(job)}
                </div>
                <div className={cn(C.mono, "text-right text-[#6B7280]")}>
                  {Md.formatRelativeTime(job.updatedAt)}
                </div>
              </>
            );
            if (!bad)
              return (
                <div key={job.id} className={cn(C.jGrid, "bg-white")}>
                  {cells}
                </div>
              );
            const step = Md.localizeJobStep(
              job.currentStep ?? job.message,
              job.status,
            );
            return (
              <Col.Collapsible
                key={job.id}
                open={open}
                onOpenChange={(n) =>
                  set((st) => {
                    const next = new Set(st.expandedJobs);
                    n ? next.add(job.id) : next.delete(job.id);
                    return { expandedJobs: next };
                  })
                }
                className="rounded-none border-0 bg-white"
              >
                <Col.CollapsibleTrigger className={C.jGrid}>
                  {cells}
                </Col.CollapsibleTrigger>
                <Col.CollapsiblePanel className="border-t border-[#ECEEF2] bg-[#FAFAFB] px-6 py-3 max-[860px]:px-4">
                  <div className="flex flex-col gap-2 text-[12px]">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#4B5563]">
                      <span>
                        任务 ID：
                        <code className="font-mono text-[11.5px] text-[#0F0F10]">
                          {job.id}
                        </code>
                      </span>
                      {step && <span>失败阶段：{step}</span>}
                    </div>
                    <div className={cn(C.err, "text-[11.5px]")}>
                      {job.error || job.message || "未记录详细错误信息"}
                    </div>
                  </div>
                </Col.CollapsiblePanel>
              </Col.Collapsible>
            );
          })}
        </div>
        {s.jobs.length > 8 && (
          <div className="border-t border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-center max-[860px]:px-4">
            {b(
              s.allHistory
                ? "收起历史记录"
                : `展开全部 ${s.jobs.length} 条记录`,
              () => set({ allHistory: !s.allHistory }),
              "ghost",
            )}
          </div>
        )}
      </section>
    );

    const issuesPanel = issues.length > 0 && (
      <section className="border-b border-[#F3E2B8] bg-[#FFFDF7]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F3E2B8]/70 bg-[#FFF7E6] px-6 py-2 text-[12px] font-medium text-[#9A4A00] max-[860px]:px-4">
          <span className="inline-flex items-center gap-1.5">
            {H.ic(L.AlertTriangle, 13)}来源变更提醒 ({issues.length})
          </span>
          {canCompile &&
            b(
              <>{H.ic(L.Play, 11)}增量重编修复</>,
              () => void handleCompile("incremental"),
              "outline",
              "xs",
              "h-6 border-[#F3D18A] bg-white text-[#9A4A00] hover:bg-[#FFF7E6]",
              compileBusy,
            )}
        </div>
        <div className="divide-y divide-[#F3E2B8]/60">
          {issues.map((issue) => (
            <div
              key={`${issue.page}:${issue.claimId}:${issue.kind}`}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 max-[860px]:px-4"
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
                <span className="text-[13px] font-medium text-[#0F0F10]">
                  {titleMap.get(Md.normalizeWikiPath(issue.page)) ?? issue.page}
                </span>
                {issue.resources.map((res) => {
                  const r = Md.resolveSourceReference(res, sourceMap);
                  return (
                    <span
                      key={res}
                      className="rounded border border-[#EAECEF] bg-white px-1.5 py-0.5 text-[11.5px] text-[#4B5563]"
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
                "bg-white",
              )}
            </div>
          ))}
        </div>
      </section>
    );

    const healthBody =
      s.loading && s.claimsData === null && !s.pages.length ? (
        <div className="divide-y divide-[#ECEEF2] px-6 max-[860px]:px-4">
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
        emptyBox(
          "尚未生成知识文档。接入资料并执行编译后，此处将展示每篇文档的引用依据与确认状态。",
        )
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
        <Tbl.Table>
          {tHeads([
            ["文档", "pl-6"],
            ["引用依据", "w-[104px] whitespace-nowrap"],
            ["关联资料", "w-[104px] whitespace-nowrap"],
            ["状态", "w-[148px] whitespace-nowrap"],
            ["操作", "w-[96px] pr-6 text-right whitespace-nowrap"],
          ])}
          <Tbl.TableBody>
            {filteredHealth.map((row) => {
              const [actLabel, actCls] =
                row.issueCount > 0
                  ? ["去排查", "font-medium text-[#9A4A00] hover:bg-[#FFF7E6]"]
                  : row.verified
                    ? [
                        "查看",
                        "text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                      ]
                    : [
                        "去确认",
                        "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                      ];
              return (
                <Tbl.TableRow
                  key={row.path}
                  {...rowNav(() => goWiki(row.path, true))}
                  className={cn(C.row, "hover:bg-[#F8FAFC]")}
                >
                  <Td className="pl-6">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {H.ic(L.FileText, 14, "shrink-0 text-[#9CA3AF]")}
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                          {row.title}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[#9CA3AF]">
                          {row.path}
                        </div>
                      </div>
                    </div>
                  </Td>
                  <Td className={cn(C.monoLg, "text-[#0F0F10]")}>
                    {row.claimCount > 0 ? `${row.claimCount} 条` : "—"}
                  </Td>
                  <Td className={cn(C.monoLg, "text-[#4B5563]")}>
                    {row.sourceCount > 0 ? `${row.sourceCount} 份` : "—"}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {row.issueCount > 0 ? (
                      <Badge variant="warning">
                        来源已变更 ({row.issueCount})
                      </Badge>
                    ) : row.verified ? (
                      dotText("bg-[#00C352]", "已确认")
                    ) : (
                      <Badge variant="warning">待确认</Badge>
                    )}
                  </Td>
                  <Td
                    className="pr-6 text-right whitespace-nowrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {b(
                      <>
                        {actLabel}
                        {H.ic(L.ArrowRight, 12)}
                      </>,
                      () => goWiki(row.path, true),
                      "ghost",
                      "xs",
                      cn("h-7 px-2", actCls),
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
          icon={H.ic(L.Activity, 16)}
          title="更新与质量"
          meta={
            activeJobs.length > 0 ? (
              <Badge variant="accent">
                {spin(11)}
                {activeJobs.length} 项任务执行中
              </Badge>
            ) : totalPending > 0 ? (
              <Badge variant="warning">{totalPending} 项待处理</Badge>
            ) : undefined
          }
          actions={
            <>
              {refreshBtn("刷新更新与质量状态", () => {
                void loadAll();
                bump("feedback", "proposal", "faq", "lint");
              })}
              {canGovern &&
                b(
                  <>{H.ic(L.ArrowLeftRight, 13)}事实纠偏</>,
                  () => set({ factSweep: true }),
                  "outline",
                  "sm",
                  undefined,
                  !s.pages.length,
                )}
              {canCompile && (
                <>
                  <DM.DropdownMenu>
                    <DM.DropdownMenuTrigger
                      aria-label="更多编译操作"
                      className="size-8 rounded-[8px] border border-[#D8DCE3] bg-white text-[#4B5563] hover:bg-[#F8FAFC] hover:text-[#0F0F10]"
                    >
                      {H.ic(L.MoreHorizontal, 15)}
                    </DM.DropdownMenuTrigger>
                    <DM.DropdownMenuContent>
                      <DM.DropdownMenuItem
                        disabled={compileBusy}
                        onSelect={() => void handleCompile("full")}
                      >
                        {H.ic(L.RotateCcw, 13)}全量重编
                      </DM.DropdownMenuItem>
                      <DM.DropdownMenuItem
                        onSelect={() =>
                          set({ draftMode: "incremental", compileOpts: true })
                        }
                      >
                        {H.ic(L.Settings2, 13)}高级编译参数
                      </DM.DropdownMenuItem>
                    </DM.DropdownMenuContent>
                  </DM.DropdownMenu>
                  {b(
                    <>
                      {compileBusy ? spin() : H.ic(L.Play, 12)}
                      {s.compilingMode === "incremental"
                        ? "排队中..."
                        : activeJobs.length > 0
                          ? "编译中..."
                          : "增量编译"}
                    </>,
                    () => void handleCompile("incremental"),
                    "default",
                    "sm",
                    undefined,
                    compileBusy,
                  )}
                </>
              )}
            </>
          }
        />
        <PageToolbar left={toolbarLeft} right={toolbarRight} />
        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="flex w-full flex-col">
            {pipelineCard}
            {historyPanel}
            <KbProposalQueue
              {...qBase}
              canWritePages={canGovern}
              refreshSignal={s.sig.proposal}
              pageTitleMap={titleMap}
              onNavigateWiki={(path) => goWiki(path, false)}
              onOpenCountChange={onPropCount}
              onProposalApplied={() => {
                void loadAll();
                bump("lint");
                onKbUpdated();
                onBadgesChanged?.();
              }}
            />
            <KbLintHealth
              {...qBase}
              canWritePages={canGovern}
              refreshSignal={s.sig.lint}
              pageTitleMap={titleMap}
              onNavigateWiki={(path) => goWiki(path, false)}
              onCreatePage={p.onCreatePageFromLint}
            />
            <KbOkfMigrationPanel
              config={config}
              kbId={kb.id}
              canWritePages={canGovern}
              onNavigateWiki={(path) => goWiki(path, false)}
              onMigrated={() => {
                void loadAll();
                bump("lint");
                onKbUpdated();
                onBadgesChanged?.();
              }}
              onNotify={onNotify}
            />
            <KbPatternFederationPanel
              config={config}
              kbId={kb.id}
              pages={s.pages}
              kbs={p.kbs ?? []}
              canWritePages={canGovern}
              onNavigateWiki={(path) => goWiki(path, false)}
              onPulled={() => {
                void loadAll();
                bump("lint");
                onKbUpdated();
                onBadgesChanged?.();
              }}
              onNotify={onNotify}
            />
            <KbFeedbackQueue
              {...qBase}
              canGovern={canGovern}
              canCompile={canCompile}
              compileBusy={compileBusy}
              refreshSignal={s.sig.feedback}
              pageTitleMap={titleMap}
              highlightFeedbackId={p.highlightFeedbackId}
              onTriggerCompile={() => void handleCompile("incremental")}
              onNavigateWiki={goWiki}
              onOpenCountChange={onFbCount}
              onFaqCreated={() => bump("faq")}
            />
            <KbFaqManager
              {...qBase}
              canWritePages={canGovern}
              refreshSignal={s.sig.faq}
              onNavigateWiki={(path) => goWiki(path, false)}
            />
            {issuesPanel}
            <section className="flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 py-3 max-[860px]:px-4">
                <div className="flex items-center gap-2.5">
                  <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                    文档质量
                  </h2>
                  <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                    {healthRows.length} 篇文档 ·{" "}
                    {healthRows.reduce((sum, r) => sum + r.claimCount, 0)}{" "}
                    条依据
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {sel(
                    healthOpts,
                    s.health,
                    (health) => set({ health }),
                    "按状态筛选文档",
                    "h-7 w-[136px] bg-white text-[12.5px]",
                  )}
                  {canCompile &&
                    issues.length > 0 &&
                    b(
                      <>{H.ic(L.Play, 12)}增量重编修复</>,
                      () => void handleCompile("incremental"),
                      "default",
                      "xs",
                      undefined,
                      compileBusy,
                    )}
                </div>
              </div>
              {healthBody}
            </section>
          </div>
        </ScrollArea>

        {dlgShell(
          s.compileOpts,
          (compileOpts) => set({ compileOpts }),
          "高级编译参数配置",
          "自定义编译器模式、额外指令、最大页数与强制覆盖策略。",
          "关闭高级编译弹窗",
          "max-w-lg",
          <form
            className="flex flex-col gap-3.5"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              const n = s.draftMaxPages.trim()
                ? Number.parseInt(s.draftMaxPages.trim(), 10)
                : undefined;
              void handleCompile(s.draftMode, {
                compilerMode: s.draftCompiler,
                instructions: s.draftInstr,
                maxPages:
                  n && Number.isInteger(n) && n >= 1 && n <= 100
                    ? n
                    : undefined,
                force: s.draftForce,
              });
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              {H.fld(
                "compileModeDraft",
                "编译范围",
                sel(COMPILE_SCOPES, s.draftMode, (draftMode) =>
                  set({ draftMode }),
                ),
              )}
              {H.fld(
                "compilerMode",
                "编译引擎",
                sel(COMPILER_MODES, s.draftCompiler, (draftCompiler) =>
                  set({ draftCompiler }),
                ),
              )}
            </div>
            {H.fld(
              "compileMaxPages",
              "最大生成文档数（可选，1–100）",
              <Input
                type="number"
                min={1}
                max={100}
                value={s.draftMaxPages}
                onValueChange={(draftMaxPages) => set({ draftMaxPages })}
                placeholder="留空则由编译器自动决定"
              />,
            )}
            {H.fld(
              "compileInstructions",
              "自定义编译指令（可选）",
              <Textarea
                rows={3}
                value={s.draftInstr}
                onValueChange={(draftInstr) => set({ draftInstr })}
                placeholder="例如：优先整理鉴权架构与 API 错误码规范，保留现有目录结构..."
              />,
            )}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2.5">
              <span className="text-[12.5px] font-medium text-[#0F0F10]">
                强制重编（覆盖已确认或未变更的文档）
              </span>
              <Switch
                size="sm"
                aria-label="强制重编"
                checked={s.draftForce}
                onCheckedChange={(draftForce) => set({ draftForce })}
              />
            </div>
            {formFoot(
              s.compilingMode !== null ? "排队中..." : "启动编译",
              compileBusy,
              H.ic(L.Play, 12),
              "mt-1",
            )}
          </form>,
        )}

        <KbFactSweepDialog
          open={s.factSweep}
          onOpenChange={(factSweep) => set({ factSweep })}
          {...qBase}
          pages={s.pages}
          onProposalsCreated={() => {
            bump("proposal", "lint");
            onBadgesChanged?.();
          }}
        />
      </PageShell>
    );
  }

  const isEmptyKb = !s.loading && !s.sources.length && !s.extCount;
  const allSelected =
    filteredSources.length > 0 &&
    filteredSources.every((x) => s.selectedIds.has(x.id));

  const sourcesBanner =
    activeJobs.length > 0 ? (
      <div className={cn(C.ban, "border-[#D6E6FF] bg-[#F0F6FF]")}>
        <div className="flex items-center gap-2 text-[#1B5FD6]">
          {spin(13)}
          <span className="font-medium">
            编译进行中（{Md.localizeJobStatus(activeJobs[0].status)} ·{" "}
            {Math.round(activeJobs[0].progress)}%）
          </span>
        </div>
        {b(
          <>查看进度{H.ic(L.ArrowRight, 12)}</>,
          goQuality,
          "ghost",
          "xs",
          "h-6 px-2 text-[#1B5FD6] hover:bg-[#DCEBFF]",
        )}
      </div>
    ) : pendingCompile.needed ? (
      <div className={cn(C.ban, "border-[#F3E2B8] bg-[#FFFDF5]")}>
        <div className="flex items-center gap-2 text-[#7A3E00]">
          {dot("bg-[#F59E0B]")}
          <span>
            {pendingCompile.uncompiled
              ? `已有 ${sourceStats.ready} 份就绪资料尚未编译生成知识文档`
              : `有 ${pendingCompile.n} 份新接入或已更新资料尚未编译`}
          </span>
        </div>
        {canCompile
          ? b(
              <>
                {s.compilingMode === "incremental"
                  ? spin(11)
                  : H.ic(L.Play, 11)}
                立即增量编译{H.ic(L.ArrowRight, 11)}
              </>,
              () => void handleCompile("incremental"),
              "outline",
              "xs",
              "h-6 border-[#F3D18A] bg-white text-[#7A3E00] hover:bg-[#FFF7E6]",
              s.compilingMode !== null,
            )
          : b(
              <>查看更新与质量{H.ic(L.ArrowRight, 12)}</>,
              goQuality,
              "ghost",
              "xs",
              "h-6 px-2 text-[#7A3E00] hover:bg-[#FFF7E6]",
            )}
      </div>
    ) : null;

  const sourcesToolbarRight =
    canWrite && s.selectedIds.size > 0 ? (
      <div className="flex items-center gap-2">
        <span className="rounded-md bg-[#E6F0FF] px-2 py-0.5 text-[12px] font-medium text-[#1B5FD6]">
          已选 {s.selectedIds.size} 项
        </span>
        {b(
          <>
            {H.ic(
              L.RefreshCw,
              12,
              s.batchBusy === "sync" ? "animate-spin" : "",
            )}
            {s.batchBusy === "sync" ? "同步中..." : "批量重新同步"}
          </>,
          () => void runBatch("sync"),
          "outline",
          "xs",
          "h-7 bg-white",
          s.batchBusy !== null,
        )}
        {b(
          <>
            {s.batchBusy === "delete" ? spin() : H.ic(L.Trash2, 12)}
            {s.batchBusy === "delete" ? "移除中..." : "批量移除"}
          </>,
          () => set({ batchDel: true }),
          "outline",
          "xs",
          "h-7 border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]",
          s.batchBusy !== null,
        )}
        {b(
          "取消选择",
          () => set({ selectedIds: new Set() }),
          "ghost",
          "xs",
          "h-7 px-2 text-[#6B7280]",
          s.batchBusy === "delete",
        )}
      </div>
    ) : (
      <div className="flex items-center gap-2.5 whitespace-nowrap font-mono text-[11.5px] tabular-nums text-[#6B7280]">
        {s.sources.length > 0 && (
          <>
            <span className="inline-flex items-center gap-1.5">
              {dot(
                sourceStats.ready === s.sources.length
                  ? "bg-[#00C352]"
                  : "bg-[#F59E0B]",
              )}
              {sourceStats.ready}/{s.sources.length} 已就绪
            </span>
            {sourceStats.chars > 0 && (
              <span className="max-[1080px]:hidden">
                · {Md.formatCompactCharCount(sourceStats.chars)}
              </span>
            )}
          </>
        )}
      </div>
    );

  const sourcesMain =
    s.loading && !s.sources.length ? (
      <div className="divide-y divide-[#ECEEF2] px-6">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="flex h-[56px] items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3">
              <Skeleton className="size-4 rounded" />
              <Skeleton className="h-6 w-9 rounded-md" />
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-3.5 w-48" />
                <Skeleton className="h-3 w-32" />
              </div>
            </div>
            <div className="flex items-center gap-6">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3.5 w-14" />
            </div>
          </div>
        ))}
      </div>
    ) : isEmptyKb ? (
      canWrite || canSync ? (
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-6 py-10 max-[860px]:px-4">
          {canWrite ? (
            renderDropZone(true)
          ) : (
            <div className="rounded-xl border border-dashed border-[#EAECEF] bg-[#FAFAFB] px-6 py-9 text-center text-[13px] text-[#6B7280]">
              当前账号无上传本地资料权限。
            </div>
          )}
          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-[#EAECEF]" aria-hidden />
            <span className="shrink-0 text-[12px] text-[#6B7280]">
              或连接外部平台自动同步
            </span>
            <div className="h-px flex-1 bg-[#EAECEF]" aria-hidden />
          </div>
          <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
            {onboardingPlatforms.map((pl) => (
              <button
                key={pl.id}
                type="button"
                disabled={!canSync}
                onClick={() => openWizard(pl.id)}
                className={cn(
                  C.plat,
                  effectiveFocusSync
                    ? "border-[#B8D4FF] bg-[#F8FBFF] hover:border-[#3782FF]/60 hover:bg-[#F0F6FF]"
                    : "border-[#EAECEF] bg-white hover:border-[#C7D2E2] hover:bg-[#FAFAFB]",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <H.PlatformBrandEmblem
                    pluginId={pl.id}
                    category={pl.category}
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#0F0F10]">
                      {pl.title}
                    </div>
                    <div className="text-[12px] whitespace-nowrap text-[#6B7280]">
                      {pl.subtitle}
                    </div>
                  </div>
                </div>
                {H.ic(L.ArrowRight, 13, "shrink-0 text-[#9CA3AF]")}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="py-14 text-center text-[13px] text-[#6B7280]">
          当前知识库暂无原始资料（只读权限）。
        </div>
      )
    ) : (
      <>
        <PageToolbar
          left={
            <>
              <InputGroup className="h-7 w-[240px] bg-white max-[640px]:w-full">
                {H.ic(L.Search, 13, "shrink-0 text-[#6B7280]")}
                <Input
                  aria-label="筛选原始资料"
                  className="h-7 text-[12.5px]"
                  value={s.query}
                  onValueChange={(query) => set({ query })}
                  placeholder="搜索资料名称或文件名..."
                />
                <InputClear aria-label="清空资料筛选">
                  {H.ic(L.X, 11)}
                </InputClear>
              </InputGroup>
              {sel(
                CHANNELS,
                s.channel,
                (channel) => set({ channel }),
                "按来源渠道筛选资料",
                "h-7 w-[118px] bg-white text-[12.5px]",
              )}
            </>
          }
          right={sourcesToolbarRight}
        />
        {!s.sources.length ? (
          emptyBox(
            "尚未拉取或上传资料",
            "点击上方同步通道的「立即同步」拉取外部资料，或直接拖拽、添加本地文档。",
            canWrite &&
              b(<>{H.ic(L.Plus, 12)}添加本地资料</>, () => setAddOpen(true)),
            "mx-auto max-w-xl gap-3",
          )
        ) : !filteredSources.length ? (
          emptyBox(
            "未找到匹配的原始资料。",
            undefined,
            b("重置筛选", () => set({ query: "", channel: "all" })),
            "py-14",
          )
        ) : (
          <Tbl.Table>
            {tHeads(
              [
                ["资料名称"],
                ["来源渠道", "w-[104px] whitespace-nowrap"],
                ["原文规模", "w-[164px] min-w-[156px] whitespace-nowrap"],
                ["解析状态", "w-[96px] whitespace-nowrap"],
                ["最近更新", "w-[112px] whitespace-nowrap"],
                ["操作", "w-[56px] pr-6 text-right whitespace-nowrap"],
              ],
              canWrite && (
                <Checkbox
                  aria-label="全选当前筛选资料"
                  checked={allSelected}
                  onCheckedChange={(c) =>
                    toggleIds(
                      filteredSources.map((x) => x.id),
                      Boolean(c),
                    )
                  }
                />
              ),
            )}
            <Tbl.TableBody>
              {filteredSources.map((src) => {
                const fmt = Ch.getSourceFormatMeta(src);
                const sub = Ch.formatSourceSubtitle(src);
                const chunks = Ch.getNumericMeta(src, "chunkCount");
                const chars = Ch.getNumericMeta(src, "char_count");
                const checked = s.selectedIds.has(src.id);
                const [stTxt, stDot] =
                  src.status === "ready"
                    ? ["text-[#4B5563]", "bg-[#00C352]"]
                    : src.status === "error"
                      ? ["font-medium text-[#B42318]", "bg-[#D92D20]"]
                      : ["font-medium text-[#9A4A00]", "bg-[#F59E0B]"];
                return (
                  <Tbl.TableRow
                    key={src.id}
                    {...rowNav(() => set({ drawerSource: src }))}
                    className={cn(
                      "group h-[56px]",
                      C.row,
                      checked
                        ? "bg-[#E6F0FF]/35 hover:bg-[#E6F0FF]/50"
                        : "hover:bg-[#F8FAFC]",
                    )}
                  >
                    <Td className="pl-6" onClick={(e) => e.stopPropagation()}>
                      {canWrite && (
                        <Checkbox
                          aria-label={`选择资料 ${src.name}`}
                          checked={checked}
                          onCheckedChange={(c) =>
                            toggleIds([src.id], Boolean(c))
                          }
                        />
                      )}
                    </Td>
                    <Td className="max-w-[380px]">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={cn(C.fmt, fmt.bg, fmt.text)}>
                          {fmt.label}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                            {src.name}
                          </div>
                          {sub && (
                            <div
                              className="truncate font-mono text-[11.5px] text-[#6B7280]"
                              title={sub}
                            >
                              {sub}
                            </div>
                          )}
                          {src.error && (
                            <div className="truncate text-[11.5px] text-[#B42318]">
                              {src.error}
                            </div>
                          )}
                        </div>
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap text-[12px] text-[#6B7280]">
                      {Md.localizeSourceType(getProvider(src) || src.type)}
                    </Td>
                    <Td className={cn(C.mono, "text-[#4B5563]")}>
                      {chars > 0 ? (
                        <span>
                          <strong className="font-medium text-[#0F0F10]">
                            {Md.formatCompactCharCount(chars)}
                          </strong>
                          {chunks > 0 ? ` · ${chunks} 段` : ""}
                        </span>
                      ) : chunks > 0 ? (
                        <span>{chunks} 段</span>
                      ) : (
                        <span className="text-[#9CA3AF]">—</span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {dotText(
                        stDot,
                        Md.localizeSourceStatus(src.status),
                        stTxt,
                      )}
                    </Td>
                    <Td className={cn(C.mono, "text-[#6B7280]")}>
                      {Md.formatRelativeTime(src.lastSyncedAt ?? src.updatedAt)}
                    </Td>
                    <Td
                      className="pr-6 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex justify-end">
                        <DM.DropdownMenu>
                          <DM.DropdownMenuTrigger
                            aria-label={`更多操作 ${src.name}`}
                            className="text-[#9CA3AF] transition-colors hover:text-[#0F0F10] data-open:text-[#0F0F10]"
                          >
                            {H.ic(L.MoreHorizontal, 15)}
                          </DM.DropdownMenuTrigger>
                          <DM.DropdownMenuContent>
                            <DM.DropdownMenuItem
                              onSelect={() => set({ drawerSource: src })}
                            >
                              {H.ic(L.FileSearch, 13)}查看原文
                            </DM.DropdownMenuItem>
                            {canWrite && (
                              <>
                                <DM.DropdownMenuItem
                                  disabled={s.syncingId === src.id}
                                  onSelect={() => void handleSync(src)}
                                >
                                  {H.ic(
                                    L.RefreshCw,
                                    13,
                                    s.syncingId === src.id
                                      ? "animate-spin"
                                      : "",
                                  )}
                                  重新同步
                                </DM.DropdownMenuItem>
                                <DM.DropdownMenuSeparator />
                                <DM.DropdownMenuItem
                                  destructive
                                  onSelect={() => set({ pendingDelete: src })}
                                >
                                  {H.ic(L.Trash2, 13)}移除资料
                                </DM.DropdownMenuItem>
                              </>
                            )}
                          </DM.DropdownMenuContent>
                        </DM.DropdownMenu>
                      </div>
                    </Td>
                  </Tbl.TableRow>
                );
              })}
            </Tbl.TableBody>
          </Tbl.Table>
        )}
      </>
    );

  return (
    <PageShell className="relative">
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onDragEnter={(e) => {
          if (canWrite && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            dragDepth.current += 1;
            set({ pageDrop: true });
          }
        }}
        onDragOver={(e) => {
          if (canWrite && e.dataTransfer.types.includes("Files"))
            e.preventDefault();
        }}
        onDragLeave={() => {
          if (!canWrite) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) set({ pageDrop: false });
        }}
        onDrop={(e) => {
          if (canWrite && e.dataTransfer.files?.length) {
            e.preventDefault();
            dragDepth.current = 0;
            set({ pageDrop: false });
            void handleFileUpload(e.dataTransfer.files, !isEmptyKb);
          }
        }}
      >
        <PageHeader
          icon={H.ic(L.Database, 16)}
          title="资料接入"
          count={s.sources.length}
          meta={
            !canWrite && !canSync ? (
              <Badge variant="secondary">只读视图</Badge>
            ) : undefined
          }
          actions={
            <>
              {refreshBtn("刷新资料与同步通道", () => {
                void loadAll();
                bump("sync");
              })}
              {canSync &&
                !isEmptyKb &&
                b(
                  <>{H.ic(L.Plug, 13)}连接外部平台</>,
                  () => openWizard(null),
                  "outline",
                  "sm",
                )}
              {canWrite &&
                !isEmptyKb &&
                b(
                  <>{H.ic(L.Plus, 14)}添加资料</>,
                  () => setAddOpen(true),
                  "default",
                  "sm",
                )}
            </>
          }
        />
        {sourcesBanner}
        <ScrollArea className="min-h-0 flex-1 bg-white">
          <Suspense fallback={null}>
            <ExternalSyncPanel
              config={config}
              kb={kb}
              embedded
              focusSync={effectiveFocusSync}
              emptySources={!s.sources.length}
              canManageSync={canSync}
              refreshSignal={s.sig.sync}
              openWizardSignal={s.sig.wizard}
              openWizardPluginId={s.wizardPluginId}
              onConnectionsCountChange={onExtCount}
              onPluginsLoaded={(plugins) => set({ plugins })}
              onNavigateQuality={goQuality}
              onSyncCompleted={(spawned) => {
                void loadAll();
                onBadgesChanged?.();
                if (spawned) onKbUpdated();
              }}
              onNotify={onNotify}
            />
          </Suspense>
          {sourcesMain}
        </ScrollArea>

        {s.pageDrop && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#3782FF] bg-[#E6F0FF]/90 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[#256FE8] text-white">
              {H.ic(L.Upload, 22)}
            </div>
            <div className="text-[15px] font-semibold text-[#0F0F10]">
              释放文件以上传并自动解析
            </div>
            <span className="text-[12.5px] text-[#1B5FD6]">
              支持多文件批量上传至「{kb.name}」
            </span>
          </div>
        )}
      </div>

      <Ch.SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={s.drawerSource?.id ?? null}
        initialSource={s.drawerSource}
        reloadTick={s.sig.chunk}
        syncing={s.drawerSource !== null && s.syncingId === s.drawerSource.id}
        onSyncSource={canWrite ? (x) => void handleSync(x) : undefined}
        onClose={() => set({ drawerSource: null })}
      />

      {dlgShell(
        s.add.open,
        setAddOpen,
        `添加资料到「${kb.name}」`,
        "支持本地文档上传、粘贴 Markdown 或抓取公开网页。",
        "关闭添加资料弹窗",
        "max-w-xl",
        <>
          <Seg.SegmentedControl
            aria-label="添加资料方式"
            value={s.add.tab}
            onValueChange={(v) => {
              if (v === "file" || v === "paste" || v === "url")
                patchAdd({ tab: v });
            }}
          >
            <Seg.SegmentedControlItem value="file">
              {H.ic(L.FileUp, 13)}上传本地文件
            </Seg.SegmentedControlItem>
            <Seg.SegmentedControlItem value="paste">
              {H.ic(L.FileText, 13)}粘贴 Markdown
            </Seg.SegmentedControlItem>
            <Seg.SegmentedControlItem value="url">
              {H.ic(L.Globe, 13)}抓取网页
            </Seg.SegmentedControlItem>
          </Seg.SegmentedControl>
          {s.add.tab === "file" ? (
            renderDropZone(false)
          ) : s.add.tab === "paste" ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const name = s.add.pasteName.trim();
                if (name && s.add.pasteContent.trim())
                  void submitJsonSource(
                    {
                      type: "upload",
                      name,
                      filename: mdFile(name),
                      content: s.add.pasteContent,
                      mimeType: "text/markdown",
                    },
                    "已添加文本资料",
                    "添加粘贴文本失败",
                  );
              }}
            >
              {H.fld(
                "pasteContent",
                "Markdown 或纯文本内容",
                <Textarea
                  rows={6}
                  className="font-mono"
                  value={s.add.pasteContent}
                  onValueChange={(pasteContent) =>
                    set((st) => {
                      const m = !st.add.pasteName.trim()
                        ? pasteContent.match(/^\s*#\s+(.+)$/m)
                        : null;
                      return {
                        add: {
                          ...st.add,
                          pasteContent,
                          pasteName: m?.[1]
                            ? m[1].trim().slice(0, 80)
                            : st.add.pasteName,
                        },
                      };
                    })
                  }
                  placeholder="# 架构设计 RFC\n\n粘贴文档后，系统将自动提取一级标题作为资料名称并生成标准 .md 文件..."
                  required
                />,
              )}
              {H.fld(
                "pasteName",
                "资料名称",
                <Input
                  value={s.add.pasteName}
                  onValueChange={(pasteName) => patchAdd({ pasteName })}
                  placeholder="粘贴含 # 标题的 Markdown 时将自动填充"
                  required
                />,
              )}
              {formFoot(
                s.submitting ? "添加中..." : "添加文本资料",
                s.submitting,
              )}
            </form>
          ) : (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const u = s.add.urlValue.trim();
                if (u)
                  void submitJsonSource(
                    {
                      type: "url",
                      name: s.add.urlName.trim() || urlLabel(u),
                      uri: u,
                      url: u,
                      config: { url: u },
                    },
                    "已抓取网页来源",
                    "接入网页来源失败",
                  );
              }}
            >
              {H.fld(
                "urlValue",
                "网页 URL",
                <Input
                  type="url"
                  value={s.add.urlValue}
                  onValueChange={(urlValue) => patchAdd({ urlValue })}
                  placeholder="https://docs.example.com/overview"
                  required
                />,
              )}
              {s.add.urlValue.trim() && !s.add.customUrlName && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2 text-[12px] text-[#6B7280]">
                  <span className="truncate">
                    来源名称将自动识别为：
                    <strong className="font-medium text-[#0F0F10]">
                      {urlLabel(s.add.urlValue)}
                    </strong>
                  </span>
                  {b(
                    "自定义名称",
                    () =>
                      patchAdd({
                        urlName: urlLabel(s.add.urlValue),
                        customUrlName: true,
                      }),
                    "ghost",
                    "xs",
                    "h-6 shrink-0 px-2 text-[11.5px]",
                  )}
                </div>
              )}
              {s.add.customUrlName &&
                H.fld(
                  "urlName",
                  "自定义来源名称（可选）",
                  <Input
                    value={s.add.urlName}
                    onValueChange={(urlName) => patchAdd({ urlName })}
                    placeholder="API 参考文档"
                  />,
                )}
              {formFoot(
                s.submitting ? "抓取中..." : "抓取并接入",
                s.submitting,
              )}
            </form>
          )}
        </>,
      )}

      {delConfirm(
        s.pendingDelete !== null,
        (o) => !o && set({ pendingDelete: null }),
        `确认移除资料「${s.pendingDelete?.name ?? ""}」？`,
        `将从「${kb.name}」中永久移除该原始资料及其全部解析原文。`,
        "确认移除",
        `从知识库 ${kb.name} 移除资料 ${s.pendingDelete?.name ?? ""}`,
        () => {
          const t = s.pendingDelete;
          set({ pendingDelete: null });
          if (t) void handleDelete(t);
        },
      )}
      {delConfirm(
        s.batchDel,
        (batchDel) => set({ batchDel }),
        `确认批量移除已选的 ${s.selectedIds.size} 份资料？`,
        `将从「${kb.name}」中永久移除所选的 ${s.selectedIds.size} 份原始资料及其全部解析原文，该操作不可恢复。`,
        "确认批量移除",
        `从知识库 ${kb.name} 批量移除 ${s.selectedIds.size} 份原始资料`,
        () => {
          set({ batchDel: false });
          void runBatch("delete");
        },
      )}
    </PageShell>
  );
}
