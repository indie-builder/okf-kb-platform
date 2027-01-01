import { publicationState } from "@okf-kb/shared";
import * as L from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import * as Api from "@/api";
import { KnowledgeModeBar } from "@/components/KnowledgeModeBar";
import {
  PageHeader,
  PageLoading,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Prog from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tbl from "@/components/ui/table";
import { usePermissions } from "@/lib/auth-context";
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
  selectedProposalId?: string;
  onSelectProposalId?: (proposalId?: string, replace?: boolean) => void;
  onOpenScenarioPage?: (pagePath: string) => void;
  highlightFeedbackId?: string | null;
  onNavigateSection: (next: KbSubView, connectionId?: string) => void;
  onNavigateWiki: (path: string, openProvenance?: boolean) => void;
  onOpenProposalCountChange?: (count: number) => void;
  onKbUpdated: () => void;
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

const INIT = {
  sources: [] as T.DataSource[],
  rawFiles: [] as { path: string; title: string }[],
  drawerRaw: null as string | null,
  pages: [] as T.OkfPageSummary[],
  jobs: [] as T.CompileJob[],
  jobsTotal: 0,
  claimsData: null as T.KbClaimsResponse | null,
  sig: {
    feedback: 0,
    proposal: 0,
    faq: 0,
    lint: 0,
  },
  loading: true,
  failed: false,
  pollFailed: false,
  drawerSource: null as T.DataSource | null,
  query: "",
  channel: "all" as ChannelFilter,
  health: "all" as HealthFilter,
  allHistory: false,
  factSweep: false,
  copiedHint: false,
};
type State = typeof INIT;
const reducer = (
  s: State,
  p: Partial<State> | ((x: State) => Partial<State>),
): State => ({ ...s, ...(typeof p === "function" ? p(s) : p) });

const C = {
  row: "cursor-pointer border-border-subtle outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
  jGrid:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 px-6 py-2.5 text-[12.5px] transition-colors duration-100 hover:bg-surface-subtle max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]",
  jHead:
    "grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 border-b border-border bg-surface-subtle px-6 py-2 text-[12px] font-medium text-muted-foreground max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]",
  mono: "whitespace-nowrap font-mono text-[12px] tabular-nums",
  monoLg: "whitespace-nowrap font-mono text-[12.5px] tabular-nums",
  dotRow: "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]",
  ban: "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-6 py-2 text-[12.5px] max-[860px]:px-4",
  fmt: "flex h-5 w-8 shrink-0 items-center justify-center rounded-[5px] border font-mono text-[11px] font-semibold",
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
    <div className={desc ? "text-[13.5px] font-medium text-foreground" : ""}>
      {title}
    </div>
    {desc && <p className="m-0 text-[12.5px]">{desc}</p>}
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
  <Tbl.TableHeader className="bg-surface-subtle">
    <Tbl.TableRow className="border-border hover:bg-surface-subtle">
      {cols.map(([l, cls]) => (
        <Tbl.TableHead key={l} className={cls}>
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
    onKbUpdated,
    onBadgesChanged,
    onNotify,
  } = p;
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canReadSync = hasPermission("sync:read");
  const canGovern = hasPermission("page:write");
  const canUpdateKb = hasPermission("kb:update");

  const goJobs = () => onNavigateSection("jobs");

  const [s, set] = useReducer(reducer, INIT);

  const bump = useCallback(
    (...ks: Array<keyof State["sig"]>) =>
      set((st) => {
        const sig = { ...st.sig };
        for (const k of ks) sig[k] += 1;
        return { sig };
      }),
    [],
  );

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadingRef = useRef(s.loading);
  loadingRef.current = s.loading;
  const jobsHeadRef = useRef<{
    id?: string;
    status?: T.CompileJobStatus;
    updatedAt?: string;
    total: number;
  }>({
    id: s.jobs[0]?.id,
    status: s.jobs[0]?.status,
    updatedAt: s.jobs[0]?.updatedAt,
    total: s.jobsTotal,
  });
  jobsHeadRef.current = {
    id: s.jobs[0]?.id,
    status: s.jobs[0]?.status,
    updatedAt: s.jobs[0]?.updatedAt,
    total: s.jobsTotal,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      const seq = ++loadSeqRef.current;
      if (!silent) set({ loading: true, failed: false });
      try {
        const [sources, pages, jobsResult, claimsData, raw] = await Promise.all(
          [
            section !== "exchange" && section !== "review" && section !== "faq"
              ? Api.listSources(config, kb.id)
              : [],
            section === "faq" ? [] : Api.listPages(config, kb.id),
            section === "exchange" || section === "review" || section === "faq"
              ? { jobs: [] as T.CompileJob[], total: 0 }
              : Api.listJobsWithTotal(config, kb.id),
            section === "quality" ? Api.getClaims(config, kb.id) : null,
            section === "sources" && !p.connectionId
              ? Api.listRawFiles(config, kb.id)
              : null,
          ],
        );
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        jobsHeadRef.current = {
          id: jobsResult.jobs[0]?.id,
          status: jobsResult.jobs[0]?.status,
          updatedAt: jobsResult.jobs[0]?.updatedAt,
          total: jobsResult.total,
        };
        set({
          sources,
          rawFiles: raw?.files ?? [],
          pages,
          jobs: jobsResult.jobs,
          jobsTotal: jobsResult.total,
          claimsData,
          pollFailed: false,
          failed: false,
          loading: false,
        });
      } catch {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        if (!silent) set({ failed: true });
      } finally {
        if (
          mountedRef.current &&
          seq === loadSeqRef.current &&
          (!silent || loadingRef.current)
        )
          set({ loading: false });
      }
    },
    [config, kb.id, section, p.connectionId],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll, kb.updatedAt]);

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
      if (dead || busy || document.visibilityState !== "visible" || !ids.length)
        return;
      busy = true;
      try {
        const res = await Promise.all(ids.map((id) => Api.getJob(config, id)));
        if (dead) return;
        const map = new Map(res.map((j) => [j.id, j]));
        set((st) => ({
          jobs: st.jobs.map((j) => map.get(j.id) ?? j),
          pollFailed: false,
        }));
        if (res.some((j) => !ACTIVE_JOB.has(j.status))) {
          onKbUpdated();
          bump("lint");
          void loadAll({ silent: true });
        }
      } catch {
        if (!dead) set({ pollFailed: true });
      } finally {
        busy = false;
      }
    };
    const t = window.setInterval(() => void poll(), ACTIVE_JOB_POLL_MS);
    const onWake = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      dead = true;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [activeKey, config, onKbUpdated, loadAll, bump]);

  useEffect(() => {
    if (section !== "jobs" && section !== "sources") return;
    let dead = false;
    let busy = false;
    let lastWakeAt = 0;

    const onWake = () => {
      if (
        dead ||
        busy ||
        loadingRef.current ||
        document.visibilityState !== "visible"
      )
        return;
      const now = Date.now();
      if (now - lastWakeAt < FOCUS_REFRESH_THROTTLE_MS) return;
      lastWakeAt = now;
      busy = true;
      void loadAll({ silent: true }).finally(() => {
        busy = false;
      });
    };

    const pollIdleJobs = () => {
      if (
        dead ||
        busy ||
        loadingRef.current ||
        document.visibilityState !== "visible"
      )
        return;
      busy = true;
      void Api.listJobsPage(config, kb.id, { page: 1, pageSize: 1 })
        .then(async ({ jobs: pageJobs, pagination }) => {
          if (dead) return;
          const newest = pageJobs[0];
          const prev = jobsHeadRef.current;
          const changed =
            newest?.id !== prev.id ||
            newest?.status !== prev.status ||
            newest?.updatedAt !== prev.updatedAt ||
            (pagination?.total !== undefined &&
              pagination.total !== prev.total);
          if (!changed) return;
          if (newest && ACTIVE_JOB.has(newest.status)) {
            const { jobs, total } = await Api.listJobsWithTotal(config, kb.id);
            if (dead) return;
            jobsHeadRef.current = {
              id: jobs[0]?.id,
              status: jobs[0]?.status,
              updatedAt: jobs[0]?.updatedAt,
              total,
            };
            set({ jobs, jobsTotal: total, pollFailed: false });
            if (!jobs.some((j) => ACTIVE_JOB.has(j.status))) {
              onKbUpdated();
              await loadAll({ silent: true });
            }
          } else {
            onKbUpdated();
            await loadAll({ silent: true });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    };

    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    const idleTimer =
      section === "jobs" && !activeKey
        ? window.setInterval(pollIdleJobs, IDLE_JOB_POLL_MS)
        : null;

    return () => {
      dead = true;
      if (idleTimer !== null) window.clearInterval(idleTimer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [section, activeKey, config, kb.id, loadAll, onKbUpdated]);

  const filteredSources = useMemo(() => {
    const q = s.query.trim().toLowerCase();
    return s.sources.filter(
      (x) =>
        (!p.connectionId || x.config.externalConnectionId === p.connectionId) &&
        matchesChannel(x, s.channel) &&
        (!q ||
          `${x.name} ${Ch.getSourceFilename(x) ?? ""} ${x.type} ${getProvider(x)} ${x.uri ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [s.sources, s.query, s.channel, p.connectionId]);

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
    if (!latest)
      return { needed: true, uncompiled: false, n: sourceStats.ready };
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
    () => healthRows.filter((r) => s.health === "all" || s.health === r.state),
    [healthRows, s.health],
  );

  const copyCommand = (cmd: string) =>
    void navigator.clipboard
      .writeText(cmd)
      .then(() => {
        set({ copiedHint: true });
        onNotify("已复制 CLI 命令", "success");
        window.setTimeout(() => set({ copiedHint: false }), 1800);
      })
      .catch(() => onNotify("复制失败，请检查剪贴板权限", "error"));

  const cliHint = (cmd: string, mcpTools: string) => (
    <div className="mt-2 flex w-full max-w-xl flex-col gap-1.5 rounded-[10px] border border-border bg-surface-subtle p-3 text-left">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          {H.ic(L.Terminal, 12, "text-muted-foreground")}
          通过 CLI 或 MCP（{mcpTools}）执行
        </span>
        <Button
          variant="outline"
          size="xs"
          className="h-6 bg-surface"
          onClick={() => copyCommand(cmd)}
        >
          {H.ic(
            s.copiedHint ? L.Check : L.Copy,
            11,
            s.copiedHint ? "text-ok" : undefined,
          )}
          {s.copiedHint ? "已复制" : "复制命令"}
        </Button>
      </div>
      <code className="overflow-x-auto whitespace-nowrap rounded-[6px] border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-foreground select-all">
        {cmd}
      </code>
    </div>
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

  if (s.failed)
    return (
      <PageShell>
        {section === "faq" && <KnowledgeModeBar active="faq" variant="strip" />}
        <PageHeader title={KB_VIEW_LABELS[section]} meta={kb.name} />
        <PageState
          title="暂时无法加载内容"
          description="请检查网络后重试，当前知识库和筛选条件会保留。"
          retry={() => void loadAll()}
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
      ? s.jobs.find((j) => j.id === p.jobId)
      : undefined;
    const featured = p.jobId ? selectedJob : (activeJobs[0] ?? s.jobs[0]);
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
    const healthOpts: { value: HealthFilter; label: string }[] = [
      { value: "all", label: `全部 (${healthRows.length})` },
      ...Object.entries(healthLabels).map(([value, label]) => ({
        value: value as HealthState,
        label: `${label} (${healthRows.filter((r) => r.state === value).length})`,
      })),
    ];
    const qBase = { config, kbId: kb.id, onNotify };

    const pipelineCard = section === "jobs" &&
      featured &&
      (selectedJob ||
        activeJobs.length > 0 ||
        featured.status === "failed") && (
        <section className="flex flex-col gap-3.5 border-b border-border bg-surface px-6 py-4 max-[860px]:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[13.5px] font-semibold text-foreground">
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
                  <span className="text-[12.5px] text-muted-foreground">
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
          <Prog.Progress value={progress} aria-label="编译进度">
            <Prog.ProgressTrack className="h-1.5 bg-surface-hover">
              <Prog.ProgressIndicator
                className={
                  featured.status === "failed"
                    ? "bg-err-dot"
                    : featured.status === "complete"
                      ? "bg-ok-dot"
                      : "bg-primary"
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
                done: "font-medium text-foreground",
                active: "font-semibold text-accent-foreground",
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
                          prevDone ? "bg-primary/45" : "bg-surface-active",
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
                        st === "done" ? "bg-ok-border" : "bg-surface-hover",
                      )}
                      aria-hidden
                    />
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs tabular-nums text-muted-foreground">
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
                  "任务失败，请检查资料状态或通过 CLI / MCP 重试编译。"}
              </span>
            </div>
          )}
        </section>
      );

    const historyPanel = section === "jobs" && s.jobs.length > 0 && (
      <section className="border-b border-border bg-surface">
        <div className={C.jHead}>
          <span>任务类型</span>
          <span>状态</span>
          <span className="max-[640px]:hidden">变更结果</span>
          <span className="text-right">最后更新</span>
        </div>
        <div className="divide-y divide-border-subtle">
          {(s.allHistory ? s.jobs : s.jobs.slice(0, 8)).map((job) => {
            const [jobStDot, jobStTxt] =
              job.status === "complete"
                ? ["bg-ok-dot", "text-text-secondary"]
                : job.status === "failed"
                  ? ["bg-err-dot", "font-medium text-err"]
                  : ["bg-primary", "font-medium text-accent-foreground"];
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
                  <span className="max-w-full truncate font-mono text-xs tabular-nums text-muted-foreground">
                    {job.id}
                  </span>
                </span>
                <span className="flex flex-col items-start gap-1">
                  {dotText(
                    jobStDot,
                    Md.localizeJobStatus(job.status),
                    jobStTxt,
                  )}
                  <span className="text-xs tabular-nums text-muted-foreground min-[641px]:hidden">
                    {jobResult(job)}
                  </span>
                </span>
                <span
                  className={cn(
                    C.mono,
                    "text-text-secondary max-[640px]:hidden",
                  )}
                >
                  {jobResult(job)}
                </span>
                <span className="flex items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground">
                  <time
                    dateTime={job.updatedAt}
                    title={new Date(job.updatedAt).toLocaleString()}
                  >
                    {Md.formatRelativeTime(job.updatedAt)}
                  </time>
                  {H.ic(
                    L.ChevronRight,
                    14,
                    "text-muted-foreground transition-colors group-hover:text-foreground",
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {s.jobs.length > 8 && (
          <div className="border-t border-border bg-surface-subtle px-6 py-2 text-center max-[860px]:px-4">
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

    const issuesPanel = section === "quality" && issues.length > 0 && (
      <section className="border-b border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] font-medium text-warn max-[860px]:px-4">
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            {H.ic(L.AlertTriangle, 13)}来源变更提醒 ({issues.length})
          </span>
        </div>
        <div className="divide-y divide-border-subtle">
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
                <span className="text-[13px] font-medium text-foreground">
                  {titleMap.get(Md.normalizeWikiPath(issue.page)) ?? issue.page}
                </span>
                {issue.resources.map((res) => {
                  const r = Md.resolveSourceReference(res, sourceMap);
                  return (
                    <span
                      key={res}
                      className="rounded-[5px] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-text-secondary"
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
      section !== "quality" ? null : s.loading &&
        s.claimsData === null &&
        !s.pages.length ? (
        <div className="divide-y divide-border-subtle px-6 max-[860px]:px-4">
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
          description="通过 CLI 或 MCP 同步并编译资料后，可在此检查文档规范、来源和核验状态。"
        >
          {sourceStats.ready > 0
            ? b("查看编译任务", goJobs, "default", "sm")
            : b(
                "原始资料",
                () => onNavigateSection("sources"),
                "default",
                "sm",
              )}
          {canReadSync &&
            b("同步连接", () => onNavigateSection("sync"), "outline", "sm")}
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
            ["文档", "pl-6 max-[640px]:pl-4"],
            ["引用依据", "w-[104px] whitespace-nowrap max-[720px]:hidden"],
            ["关联资料", "w-[104px] whitespace-nowrap max-[720px]:hidden"],
            ["状态", "w-[140px] whitespace-nowrap max-[640px]:w-[84px]"],
            [
              "操作",
              "w-[100px] pr-6 text-right whitespace-nowrap max-[640px]:hidden",
            ],
          ])}
          <Tbl.TableBody>
            {filteredHealth.map((row) => {
              const actLabel =
                row.state === "drift"
                  ? "去排查"
                  : row.state === "expired"
                    ? "去复核"
                    : row.state === "draft"
                      ? "审阅草稿"
                      : row.state === "unverified"
                        ? "去核验"
                        : "查看";
              return (
                <Tbl.TableRow
                  key={row.path}
                  {...rowNav(() => goWiki(row.path, row.state === "drift"))}
                  className={cn(C.row, "hover:bg-surface-subtle")}
                >
                  <Td className="pl-6 max-[640px]:pl-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {H.ic(L.FileText, 14, "shrink-0 text-muted-foreground")}
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-[13.5px] font-medium text-foreground [overflow-wrap:anywhere]">
                          {row.title}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground max-[640px]:hidden">
                          {row.path}
                        </div>
                        <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground min-[641px]:hidden">
                          {row.sourceCount} 份资料 · {row.claimCount} 条依据
                        </span>
                      </div>
                    </div>
                  </Td>
                  <Td
                    className={cn(
                      C.monoLg,
                      "text-foreground max-[720px]:hidden",
                    )}
                  >
                    {row.claimCount > 0 ? `${row.claimCount} 条` : "—"}
                  </Td>
                  <Td
                    className={cn(
                      C.monoLg,
                      "text-text-secondary max-[720px]:hidden",
                    )}
                  >
                    {row.sourceCount > 0 ? `${row.sourceCount} 份` : "—"}
                  </Td>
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
                      <div className="mt-1 font-mono text-xs tabular-nums text-muted-foreground">
                        {new Date(row.staleAfterMs).toISOString().slice(0, 10)}
                      </div>
                    )}
                  </Td>
                  <Td
                    className="pr-6 text-right whitespace-nowrap max-[640px]:hidden"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {b(
                      <>
                        {actLabel}
                        {H.ic(L.ArrowRight, 12)}
                      </>,
                      () => goWiki(row.path, row.state === "drift"),
                      "ghost",
                      "xs",
                      "h-7 px-2 text-accent-foreground hover:bg-accent hover:text-accent-foreground",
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
        {section === "faq" && <KnowledgeModeBar active="faq" variant="strip" />}
        <PageHeader
          icon={H.ic(sectionIcon, 16)}
          title={title}
          count={
            section === "jobs"
              ? s.jobs.length
              : section === "quality"
                ? healthRows.length
                : undefined
          }
          meta={kb.name}
          actions={
            section === "feedback" || section === "faq" ? undefined : (
              <>
                {refreshBtn("刷新" + title, () => {
                  void loadAll();
                  bump("feedback", "proposal", "faq", "lint");
                })}
                {section === "review" &&
                  canGovern &&
                  b(
                    <>{H.ic(L.ArrowLeftRight, 13)}事实纠偏</>,
                    () => set({ factSweep: true }),
                    "outline",
                    "sm",
                    undefined,
                    !s.pages.length,
                  )}
              </>
            )
          }
        />
        {s.pollFailed && (
          <div
            role="status"
            className={cn(C.ban, "border-warn-border bg-warn-bg text-warn")}
          >
            暂时无法更新任务进度，正在自动重试。
            {b("立即刷新", () => void loadAll())}
          </div>
        )}
        {section === "jobs" && !s.loading && s.jobs.length > 0 && (
          <PageToolbar
            left={
              <span className="tabular-nums text-text-secondary">
                {sourceStats.ready} 份就绪资料 · {s.pages.length} 篇文档
                {pendingCompile.needed && (
                  <span className="ml-3 font-medium text-warn">
                    {pendingCompile.n} 份待编译
                  </span>
                )}
              </span>
            }
            right={
              <>
                {b("原始资料", () => onNavigateSection("sources"))}
                {s.pages.length > 0 &&
                  b("阅读文档", () => onNavigateSection("wiki"))}
              </>
            }
          />
        )}
        <ScrollArea className="min-h-0 flex-1 bg-surface">
          <div className="flex w-full flex-col">
            {p.jobId && !s.loading && (
              <div
                className={cn(
                  C.ban,
                  "border-accent-border bg-accent text-accent-foreground",
                )}
              >
                <span className="min-w-0 truncate">
                  {selectedJob ? "任务详情" : "未找到关联任务"} · {p.jobId}
                </span>
                {b("返回全部任务", goJobs)}
              </div>
            )}
            {pipelineCard}
            {!p.jobId && historyPanel}
            {section === "jobs" &&
              !p.jobId &&
              !s.jobs.length &&
              (s.loading ? (
                <PageLoading label="正在加载编译任务" />
              ) : (
                <PageState
                  className="min-h-72"
                  icon={H.ic(L.Hammer, 21)}
                  title="暂无编译任务记录"
                  description={
                    sourceStats.ready
                      ? `已有 ${sourceStats.ready} 份就绪资料。通过 CLI 或 MCP 触发编译后，可在此实时追踪流水线进度与错误诊断。`
                      : "通过 CLI 或 MCP 接入外部资料并触发编译后，可在此查看流水线阶段与历史记录。"
                  }
                >
                  <div className="flex w-full flex-col items-center gap-3">
                    {cliHint(
                      sourceStats.ready
                        ? `okfkb compile --kb ${kb.id} --wait`
                        : `okfkb sync provision github --kb ${kb.id} --repo-url <repo> --wait`,
                      sourceStats.ready
                        ? "kb_compile"
                        : "kb_sync_provision / kb_compile",
                    )}
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {canReadSync &&
                        b(
                          "查看同步连接",
                          () => onNavigateSection("sync"),
                          "outline",
                          "sm",
                        )}
                      {b(
                        "查看原始资料",
                        () => onNavigateSection("sources"),
                        "outline",
                        "sm",
                      )}
                    </div>
                  </div>
                </PageState>
              ))}
            {section === "review" && (
              <>
                <p className="m-0 border-b border-border bg-surface-subtle px-6 py-3 text-[13px] leading-5 text-text-secondary max-[860px]:px-4">
                  核对文档差异后可应用或驳回提案。用「事实纠偏」查找过时表述，批量生成提案。
                </p>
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
                    void loadAll();
                    bump("lint");
                    onKbUpdated();
                  }}
                />
              </>
            )}
            {section === "quality" && !!s.pages.length && (
              <KbLintHealth
                {...qBase}
                refreshSignal={s.sig.lint}
                pageTitleMap={titleMap}
                onNavigateWiki={(path) => goWiki(path, false)}
              />
            )}
            {section === "exchange" && (
              <>
                {p.children}
                <KbOkfMigrationPanel
                  config={config}
                  kbId={kb.id}
                  canPreview={canUpdateKb}
                  onNavigateWiki={(path) => goWiki(path, false)}
                  onNotify={onNotify}
                />
                <KbPatternFederationPanel
                  config={config}
                  kbId={kb.id}
                  pages={s.pages}
                  kbs={p.kbs ?? []}
                  canPreviewPull={canUpdateKb}
                  onNotify={onNotify}
                />
              </>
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
              />
            )}
            {section === "faq" && (
              <KbFaqManager
                {...qBase}
                canWritePages={canGovern}
                refreshSignal={s.sig.faq}
                onNavigateWiki={(path) => goWiki(path, false)}
              />
            )}
            {section === "quality" && !s.pages.length && healthBody}
            {section === "quality" && !!s.pages.length && (
              <>
                {issuesPanel}
                <section className="flex flex-col">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-6 py-3 max-[860px]:px-4">
                    <div className="flex items-center gap-2.5">
                      <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
                        文档核验
                      </h2>
                      <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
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
                        "h-7 w-[136px] bg-surface text-[12.5px]",
                      )}
                    </div>
                  </div>
                  {healthBody}
                </section>
              </>
            )}
          </div>
        </ScrollArea>

        {section === "review" && (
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
        )}
      </PageShell>
    );
  }

  const isEmptyKb =
    !s.loading && !s.sources.length && !s.rawFiles.length && !p.connectionId;
  const filteredRaw =
    s.channel === "all" || s.channel === "raw"
      ? s.rawFiles.filter((f) =>
          `${f.title} ${f.path}`
            .toLowerCase()
            .includes(s.query.trim().toLowerCase()),
        )
      : [];
  const currentSourceId = s.drawerSource?.id ?? s.drawerRaw;
  const pagesBySource = new Map<string, T.OkfPageSummary[]>();
  for (const page of s.pages) {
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

  const sourcesBanner =
    activeJobs.length > 0 ? (
      <div className={cn(C.ban, "border-accent-border bg-accent")}>
        <div className="flex items-center gap-2 tabular-nums text-accent-foreground">
          {spin(13)}
          <span className="font-medium">
            编译进行中（{Md.localizeJobStatus(activeJobs[0].status)} ·{" "}
            {Math.round(activeJobs[0].progress)}%）
          </span>
        </div>
        {b(
          <>查看进度{H.ic(L.ArrowRight, 12)}</>,
          goJobs,
          "ghost",
          "xs",
          "h-6 px-2 text-accent-foreground hover:bg-accent hover:text-accent-foreground",
        )}
      </div>
    ) : pendingCompile.needed ? (
      <div className={cn(C.ban, "border-warn-border bg-warn-bg")}>
        <div className="flex items-center gap-2 tabular-nums text-warn">
          {dot("bg-warn-dot")}
          <span>
            {pendingCompile.uncompiled
              ? `已有 ${sourceStats.ready} 份就绪资料尚未编译生成知识文档`
              : `有 ${pendingCompile.n} 份新接入或已更新资料尚未编译`}
          </span>
        </div>
        {b(
          <>查看编译任务{H.ic(L.ArrowRight, 12)}</>,
          goJobs,
          "ghost",
          "xs",
          "h-6 px-2 text-warn hover:bg-warn-bg",
        )}
      </div>
    ) : null;

  const sourcesToolbarRight = (
    <div className="flex items-center gap-2.5 whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
      {s.sources.length > 0 && (
        <>
          <span className="inline-flex items-center gap-1.5">
            {dot(
              sourceStats.ready === s.sources.length
                ? "bg-ok-dot"
                : "bg-warn-dot",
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

  const relatedCell = (id: string) => {
    const pages = pagesBySource.get(id) ?? [];
    return (
      <Td className="text-xs tabular-nums text-muted-foreground max-[900px]:hidden">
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

  const sourcesMain =
    s.loading && !s.sources.length ? (
      <PageLoading label="正在加载原始资料" />
    ) : isEmptyKb ? (
      <PageState
        className="min-h-72"
        icon={H.ic(L.Database, 21)}
        title="当前知识库暂无原始资料"
        description="通过 CLI 或 MCP 自动同步外部代码仓、文档空间或网页后，原始资料与解析状态会展示在这里。"
      >
        <div className="flex w-full flex-col items-center gap-3">
          {cliHint(
            `okfkb sync provision github --kb ${kb.id} --repo-url <repo> --wait`,
            "kb_sync_provision / kb_sync_upsert",
          )}
          {canReadSync && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigateSection("sync")}
            >
              <L.Cable size={14} aria-hidden />
              查看同步连接
            </Button>
          )}
        </div>
      </PageState>
    ) : (
      <>
        <PageToolbar
          left={
            <>
              <InputGroup className="h-7 w-[240px] bg-surface max-[640px]:w-full">
                {H.ic(L.Search, 13, "shrink-0 text-muted-foreground")}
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
                s.rawFiles.length
                  ? CHANNELS
                  : CHANNELS.filter((c) => c.value !== "raw"),
                s.channel,
                (channel) => set({ channel }),
                "按来源渠道筛选资料",
                "h-7 w-[118px] bg-surface text-[12.5px]",
              )}
            </>
          }
          right={sourcesToolbarRight}
        />
        {!filteredSources.length && !filteredRaw.length ? (
          emptyBox(
            "未找到匹配的原始资料。",
            undefined,
            b("重置筛选", () => set({ query: "", channel: "all" })),
            "py-14",
          )
        ) : (
          <Tbl.Table className="table-fixed">
            {tHeads([
              ["资料名称", "pl-6 max-[640px]:pl-4"],
              ["来源渠道", "w-[104px] whitespace-nowrap max-[760px]:hidden"],
              ["原文规模", "w-[108px] whitespace-nowrap max-[1130px]:hidden"],
              ["OKF 文档", "w-[100px] whitespace-nowrap max-[900px]:hidden"],
              ["解析状态", "w-[96px] whitespace-nowrap max-[640px]:w-[78px]"],
              ["最近更新", "w-[112px] whitespace-nowrap max-[760px]:hidden"],
              [
                "操作",
                "w-[56px] pr-6 text-right whitespace-nowrap max-[640px]:w-[48px] max-[640px]:pr-4",
              ],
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
                      "hover:bg-surface-subtle",
                    )}
                  >
                    <Td className="min-w-0 pl-6 max-[640px]:pl-4">
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className={cn(
                            C.fmt,
                            fmt.bg,
                            fmt.text,
                            "max-[560px]:hidden",
                          )}
                        >
                          {fmt.label}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-foreground">
                            {src.name}
                          </div>
                          {sub && sub !== src.name && (
                            <div
                              className="truncate font-mono text-xs text-muted-foreground"
                              title={sub}
                            >
                              {sub}
                            </div>
                          )}
                          {src.error && (
                            <div className="truncate text-xs text-err">
                              {src.error}
                            </div>
                          )}
                        </div>
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap text-[12px] text-muted-foreground max-[760px]:hidden">
                      {displaySourceChannel(src)}
                    </Td>
                    <Td
                      className={cn(
                        C.mono,
                        "text-text-secondary max-[1130px]:hidden",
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
                        "text-muted-foreground max-[760px]:hidden",
                      )}
                    >
                      {Md.formatRelativeTime(src.lastSyncedAt ?? src.updatedAt)}
                    </Td>
                    <Td
                      className="pr-6 text-right text-muted-foreground max-[640px]:pr-4"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`查看原文 ${src.name}`}
                        onClick={() => set({ drawerSource: src })}
                      >
                        {H.ic(L.FileSearch, 15)}
                      </Button>
                    </Td>
                  </Tbl.TableRow>
                );
              })}
              {filteredRaw.map((file) => (
                <Tbl.TableRow
                  key={file.path}
                  {...rowNav(() => set({ drawerRaw: file.path }))}
                  className={cn(C.row, "h-[52px] hover:bg-surface-subtle")}
                >
                  <Td className="min-w-0 pl-6 max-[640px]:pl-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={cn(
                          C.fmt,
                          "border-accent-border bg-accent text-accent-foreground max-[560px]:hidden",
                        )}
                      >
                        MD
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-foreground">
                          {file.title}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          {file.path}
                        </div>
                      </div>
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-[12px] text-muted-foreground max-[760px]:hidden">
                    知识包
                  </Td>
                  <Td className="whitespace-nowrap text-[12px] text-muted-foreground max-[1130px]:hidden">
                    Markdown
                  </Td>
                  {relatedCell(file.path)}
                  <Td className="whitespace-nowrap text-[12px] text-text-secondary">
                    只读原文
                  </Td>
                  <Td className="whitespace-nowrap font-mono text-[12px] text-muted-foreground max-[760px]:hidden">
                    —
                  </Td>
                  <Td
                    className="pr-6 text-right text-muted-foreground max-[640px]:pr-4"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`查看原文 ${file.title}`}
                      onClick={() => set({ drawerRaw: file.path })}
                    >
                      {H.ic(L.FileSearch, 15)}
                    </Button>
                  </Td>
                </Tbl.TableRow>
              ))}
            </Tbl.TableBody>
          </Tbl.Table>
        )}
      </>
    );

  return (
    <PageShell>
      <PageHeader
        icon={H.ic(L.Database, 16)}
        title="原始资料"
        count={s.sources.length + s.rawFiles.length}
        meta={kb.name}
        actions={refreshBtn("刷新原始资料", () => void loadAll())}
      />
      {p.connectionId && (
        <div
          className={cn(
            C.ban,
            "border-accent-border bg-accent text-accent-foreground",
          )}
        >
          <span className="tabular-nums">
            仅查看所选连接的原始资料 · {filteredSources.length} 份
          </span>
          {b("查看全部资料", () => onNavigateSection("sources"))}
        </div>
      )}
      {sourcesBanner}
      <ScrollArea className="min-h-0 flex-1 bg-surface">
        {sourcesMain}
      </ScrollArea>

      <Ch.SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={currentSourceId}
        relatedPages={
          currentSourceId ? pagesBySource.get(currentSourceId) : undefined
        }
        onOpenPage={goWiki}
        initialSource={s.drawerSource}
        onClose={() => set({ drawerSource: null, drawerRaw: null })}
      />
    </PageShell>
  );
}
