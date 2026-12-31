import type { KbSearchMode, KbSearchTrust } from "@/types";

export type SearchOptions = {
  mode: KbSearchMode;
  trust: KbSearchTrust;
  includeRaw: boolean;
  limit: number;
  hit?: string;
};

export const KB_VIEW_LABELS = {
  wiki: "OKF 文档",
  scenarios: "业务场景",
  search: "全文检索",
  graph: "知识图谱",
  ask: "库内问答",
  sync: "同步连接",
  sources: "原始资料",
  jobs: "编译任务",
  quality: "文档质量",
  review: "修订提案",
  audits: "自查与漂移",
  evals: "评测与基准",
  ledgers: "核验台账",
  feedback: "用户反馈",
  requests: "知识需求",
  faq: "标准问答",
  exchange: "知识包管理",
  integrations: "MCP 与 CLI",
  settings: "知识库设置",
};
export type KbSubView = keyof typeof KB_VIEW_LABELS;
export type GovernanceSubView = "members" | "api-keys" | "audit" | "settings";

export type AppRoute =
  | { section: "setup" }
  | { section: "login"; redirect?: string }
  | { section: "register" }
  | { section: "invite"; token: string }
  | { section: "account"; wsId: string }
  | { section: "users"; wsId: string }
  | { section: "integrations"; wsId: string }
  | {
      section: "kbs";
      wsId: string;
      searchQuery?: string;
      trust?: KbSearchTrust;
    }
  | { section: "tasks"; wsId: string; searchQuery?: string }
  | {
      section: "kb";
      wsId: string;
      kbId: string;
      kbView: KbSubView;
      searchQuery?: string;
      searchOptions?: SearchOptions;
      page?: string;
      pageSection?: string;
      scenarioReview?: boolean;
      scenarioEdit?: "new" | "edit";
      openProvenance?: boolean;
      connectionId?: string;
      jobId?: string;
      graphMode?: "links" | "business";
      graphScope?: "kb" | "workspace";
      graphRoot?: string;
      graphDepth?: number;
      impactTarget?: string;
      impactKind?: string;
      impactDirection?: "reverse" | "forward" | "both";
      impactDepth?: number;
      proposalId?: string;
      auditId?: string;
      evalTab?: "routing" | "benchmark";
      runId?: string;
      taskId?: string;
      arm?: string;
      ledgerId?: string;
      scenarioPath?: string;
      feedbackId?: string;
      myRequests?: boolean;
      requestId?: string;
      sessionId?: string;
    }
  | {
      section: "chat";
      wsId: string;
      kbId?: string;
      sessionId?: string;
      shareToken?: string;
    }
  | {
      section: "governance";
      wsId: string;
      govView: GovernanceSubView;
      kbId?: string;
    }
  | { section: "system"; wsId: string };

const GOV_VIEWS = new Set<GovernanceSubView>([
  "members",
  "api-keys",
  "audit",
  "settings",
]);

const normalizeKbView = (raw: string | null | undefined): KbSubView =>
  raw && Object.hasOwn(KB_VIEW_LABELS, raw) ? (raw as KbSubView) : "wiki";

const normalizeGovView = (raw: string | null | undefined): GovernanceSubView =>
  raw === "keys" || raw === "integrations" || raw === "mcp"
    ? "api-keys"
    : raw && GOV_VIEWS.has(raw as GovernanceSubView)
      ? (raw as GovernanceSubView)
      : "members";

export function sanitizeRedirectPath(
  raw: string | null | undefined,
): string | undefined {
  const t = raw?.trim();
  if (!t || !t.startsWith("/") || t.startsWith("//")) return undefined;
  if (
    t.startsWith("/login") ||
    t.startsWith("/register") ||
    t.startsWith("/setup")
  )
    return undefined;
  return t;
}

export const isStandaloneAuthRoute = (route: AppRoute): boolean =>
  route.section === "setup" ||
  route.section === "login" ||
  route.section === "register" ||
  route.section === "invite";

export const getRouteWsId = (
  route: AppRoute,
  fallbackWsId = "ws-default",
): string => ("wsId" in route && route.wsId ? route.wsId : fallbackWsId);

export function parseAppRoute(
  pathname: string,
  search: string,
  fallbackWsId = "ws-default",
): AppRoute {
  const [s0, s1, s2, s3, s4] = pathname
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
  const params = new URLSearchParams(search);
  const filter = params.get("trust");
  const trust = filter === "current" || filter === "reviewed" ? filter : "all";

  if (s0 === "setup") return { section: "setup" };
  if (s0 === "login")
    return {
      section: "login",
      redirect: sanitizeRedirectPath(params.get("redirect")),
    };
  if (s0 === "register") return { section: "register" };
  if (s0 === "invite" && s1) return { section: "invite", token: s1 };
  if (s0 === "platform" && s1 === "users")
    return { section: "users", wsId: fallbackWsId };
  if (s0 === "account") return { section: "account", wsId: fallbackWsId };

  if (s0 === "projects" && s1) {
    const wsId = s1;
    if (s2 === "kbs" && s3) {
      const kbId = s3;
      const rawView = s4 ?? params.get("tab");
      const mode = params.get("mode");
      const feedbackId = params.get("feedbackId") || undefined;
      const kbView =
        (rawView === "wiki" || !rawView) &&
        (mode === "search" || mode === "graph")
          ? mode
          : rawView === "sources" && params.get("focus") === "sync"
            ? "sync"
            : feedbackId && (rawView === "quality" || rawView === "jobs")
              ? "feedback"
              : normalizeKbView(rawView);
      const base = { section: "kb", wsId, kbId, kbView } as const;
      if (kbView === "search") {
        const limit = Number(params.get("limit"));
        return {
          ...base,
          searchQuery: params.get("q") || undefined,
          searchOptions: {
            mode: mode === "bm25" || mode === "exact" ? mode : "graph",
            trust,
            includeRaw: trust === "all" && params.get("raw") === "1",
            limit: limit === 5 || limit === 20 ? limit : 10,
            hit: params.get("hit") || undefined,
          },
        };
      }
      if (kbView === "scenarios") {
        const rawEdit = params.get("edit");
        const scenarioEdit =
          rawEdit === "new"
            ? "new"
            : rawEdit === "1" || rawEdit === "edit"
              ? "edit"
              : undefined;
        return {
          ...base,
          page: params.get("page") || undefined,
          searchQuery: params.get("q") || undefined,
          scenarioReview: params.get("state") === "review",
          scenarioEdit,
        };
      }
      if (kbView === "wiki") {
        return {
          ...base,
          page: params.get("page") || undefined,
          pageSection: params.get("section") || undefined,
          openProvenance:
            params.get("panel") === "provenance" ? true : undefined,
        };
      }
      if (kbView === "graph") {
        const scope = params.get("scope");
        const rawDepth = params.get("depth")?.trim();
        const graphDepth =
          rawDepth && /^[1-3]$/u.test(rawDepth) ? Number(rawDepth) : undefined;
        const rawImpactDepth = params.get("impactDepth")?.trim();
        const impactDepth =
          rawImpactDepth && /^[1-4]$/u.test(rawImpactDepth)
            ? Number(rawImpactDepth)
            : undefined;
        const direction = params.get("direction");
        return {
          ...base,
          graphMode: mode === "links" || mode === "business" ? mode : undefined,
          graphScope:
            scope === "kb" || scope === "workspace" ? scope : undefined,
          graphRoot: params.get("root") || undefined,
          graphDepth,
          impactTarget: params.get("target") || undefined,
          impactKind: params.get("targetKind") || undefined,
          impactDirection:
            direction === "reverse" ||
            direction === "forward" ||
            direction === "both"
              ? direction
              : undefined,
          impactDepth,
        };
      }
      if (kbView === "sources" || kbView === "sync")
        return { ...base, connectionId: params.get("connection") || undefined };
      if (kbView === "jobs")
        return { ...base, jobId: params.get("job") || undefined };
      if (kbView === "review")
        return { ...base, proposalId: params.get("proposalId") || undefined };
      if (kbView === "audits")
        return { ...base, auditId: params.get("auditId") || undefined };
      if (kbView === "evals") {
        const tab = params.get("tab");
        return {
          ...base,
          evalTab: tab === "routing" || tab === "benchmark" ? tab : undefined,
          runId: params.get("runId") || undefined,
          taskId: params.get("taskId") || undefined,
          arm: params.get("arm") || undefined,
        };
      }
      if (kbView === "ledgers")
        return {
          ...base,
          ledgerId: params.get("ledgerId") || undefined,
          scenarioPath: params.get("scenario") || undefined,
        };
      if (kbView === "requests")
        return {
          ...base,
          myRequests: params.get("scope") === "mine",
          requestId: params.get("requestId") || undefined,
        };
      if (kbView === "feedback") return { ...base, feedbackId };
      if (kbView === "ask")
        return { ...base, sessionId: params.get("session") || undefined };
      return base;
    }
    if (s2 === "tasks")
      return {
        section: "tasks",
        wsId,
        searchQuery: params.get("q") || undefined,
      };
    if (s2 === "chat") {
      if (s3 === "shared" && s4)
        return { section: "chat", wsId, shareToken: s4 };
      return {
        section: "chat",
        wsId,
        kbId: params.get("kbId") || undefined,
        sessionId: params.get("session") || undefined,
      };
    }
    if (s2 === "governance")
      return {
        section: "governance",
        wsId,
        kbId: params.get("kbId") || undefined,
        govView: normalizeGovView(s3 ?? params.get("tab")),
      };
    if (s2 === "integrations") return { section: "integrations", wsId };
    if (s2 === "system") return { section: "system", wsId };
    return {
      section: "kbs",
      wsId,
      searchQuery: params.get("q") || undefined,
      trust,
    };
  }

  return { section: "kbs", wsId: fallbackWsId };
}

export function buildAppUrl(route: AppRoute): string {
  if (route.section === "setup") return "/setup";
  if (route.section === "register") return "/register";
  if (route.section === "account") return "/account";
  if (route.section === "users") return "/platform/users";
  if (route.section === "invite")
    return `/invite/${encodeURIComponent(route.token)}`;
  if (route.section === "login") {
    const safe = sanitizeRedirectPath(route.redirect);
    return safe
      ? `/login?${new URLSearchParams({ redirect: safe }).toString()}`
      : "/login";
  }

  const ws = encodeURIComponent(route.wsId);
  if (route.section === "kbs" || route.section === "tasks")
    return (
      "/projects/" +
      ws +
      "/" +
      route.section +
      (route.searchQuery
        ? "?" +
          new URLSearchParams({
            q: route.searchQuery,
            ...(route.section === "kbs" && route.trust && route.trust !== "all"
              ? { trust: route.trust }
              : {}),
          })
        : "")
    );
  if (route.section === "integrations")
    return "/projects/" + ws + "/integrations";
  if (route.section === "system") return `/projects/${ws}/system`;
  if (route.section === "governance")
    return (
      "/projects/" +
      ws +
      "/governance/" +
      route.govView +
      (route.kbId ? "?" + new URLSearchParams({ kbId: route.kbId }) : "")
    );
  if (route.section === "chat") {
    if (route.shareToken)
      return `/projects/${ws}/chat/shared/${encodeURIComponent(route.shareToken)}`;
    const params = new URLSearchParams();
    if (route.kbId) params.set("kbId", route.kbId);
    if (route.sessionId) params.set("session", route.sessionId);
    const qs = params.toString();
    return `/projects/${ws}/chat${qs ? `?${qs}` : ""}`;
  }

  const base = `/projects/${ws}/kbs/${encodeURIComponent(route.kbId)}/${route.kbView}`;
  const params = new URLSearchParams();
  if (route.kbView === "wiki") {
    if (route.page) params.set("page", route.page);
    if (route.pageSection) params.set("section", route.pageSection);
    if (route.openProvenance) params.set("panel", "provenance");
  } else if (route.kbView === "scenarios") {
    if (route.page) params.set("page", route.page);
    if (route.searchQuery) params.set("q", route.searchQuery);
    if (route.scenarioReview) params.set("state", "review");
    if (route.scenarioEdit === "new") params.set("edit", "new");
    else if (route.scenarioEdit === "edit") params.set("edit", "1");
  } else if (route.kbView === "search" && route.searchQuery) {
    params.set("q", route.searchQuery);
    const opts = route.searchOptions;
    if (opts) {
      if (opts.mode !== "graph") params.set("mode", opts.mode);
      if (opts.trust !== "all") params.set("trust", opts.trust);
      if (opts.includeRaw) params.set("raw", "1");
      if (opts.limit !== 10) params.set("limit", String(opts.limit));
      if (opts.hit) params.set("hit", opts.hit);
    }
  } else if (route.kbView === "graph") {
    if (route.graphMode) params.set("mode", route.graphMode);
    if (route.graphScope) params.set("scope", route.graphScope);
    if (route.graphRoot) params.set("root", route.graphRoot);
    if (
      route.graphDepth !== undefined &&
      Number.isInteger(route.graphDepth) &&
      route.graphDepth >= 1 &&
      route.graphDepth <= 3
    )
      params.set("depth", String(route.graphDepth));
    if (route.impactTarget) params.set("target", route.impactTarget);
    if (route.impactKind) params.set("targetKind", route.impactKind);
    if (route.impactDirection) params.set("direction", route.impactDirection);
    if (
      route.impactDepth !== undefined &&
      Number.isInteger(route.impactDepth) &&
      route.impactDepth >= 1 &&
      route.impactDepth <= 4
    )
      params.set("impactDepth", String(route.impactDepth));
  } else if (
    (route.kbView === "sources" || route.kbView === "sync") &&
    route.connectionId
  )
    params.set("connection", route.connectionId);
  else if (route.kbView === "jobs" && route.jobId)
    params.set("job", route.jobId);
  else if (route.kbView === "review" && route.proposalId)
    params.set("proposalId", route.proposalId);
  else if (route.kbView === "audits" && route.auditId)
    params.set("auditId", route.auditId);
  else if (route.kbView === "evals") {
    if (route.evalTab) params.set("tab", route.evalTab);
    if (route.runId) params.set("runId", route.runId);
    if (route.taskId) params.set("taskId", route.taskId);
    if (route.arm) params.set("arm", route.arm);
  } else if (route.kbView === "ledgers") {
    if (route.ledgerId) params.set("ledgerId", route.ledgerId);
    if (route.scenarioPath) params.set("scenario", route.scenarioPath);
  } else if (route.kbView === "feedback" && route.feedbackId)
    params.set("feedbackId", route.feedbackId);
  else if (route.kbView === "requests") {
    if (route.myRequests) params.set("scope", "mine");
    if (route.requestId) params.set("requestId", route.requestId);
  } else if (route.kbView === "ask" && route.sessionId)
    params.set("session", route.sessionId);
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ""}`;
}
