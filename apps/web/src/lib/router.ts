export type KbSubView =
  "wiki" | "ask" | "sources" | "quality" | "integrations" | "settings";
export type WikiMode = "docs" | "search" | "graph";
export type GovernanceSubView = "members" | "api-keys" | "audit" | "settings";

export type AppRoute =
  | { section: "setup" }
  | { section: "login"; redirect?: string }
  | { section: "register" }
  | { section: "invite"; token: string }
  | { section: "account"; wsId: string }
  | { section: "kbs"; wsId: string }
  | {
      section: "kb";
      wsId: string;
      kbId: string;
      kbView: KbSubView;
      wikiMode?: WikiMode;
      searchQuery?: string;
      page?: string;
      pageSection?: string;
      openProvenance?: boolean;
      focusSync?: boolean;
      feedbackId?: string;
      sessionId?: string;
    }
  | {
      section: "chat";
      wsId: string;
      kbId?: string;
      sessionId?: string;
      shareToken?: string;
    }
  | { section: "governance"; wsId: string; govView: GovernanceSubView }
  | { section: "system"; wsId: string };

const KB_VIEWS = new Set<KbSubView>([
  "wiki",
  "ask",
  "sources",
  "quality",
  "integrations",
  "settings",
]);
const GOV_VIEWS = new Set<GovernanceSubView>([
  "members",
  "api-keys",
  "audit",
  "settings",
]);

const normalizeKbView = (raw: string | null | undefined): KbSubView =>
  raw && KB_VIEWS.has(raw as KbSubView) ? (raw as KbSubView) : "wiki";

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

  if (s0 === "setup") return { section: "setup" };
  if (s0 === "login")
    return {
      section: "login",
      redirect: sanitizeRedirectPath(params.get("redirect")),
    };
  if (s0 === "register") return { section: "register" };
  if (s0 === "invite" && s1) return { section: "invite", token: s1 };
  if (s0 === "account") return { section: "account", wsId: fallbackWsId };

  if (s0 === "projects" && s1) {
    const wsId = s1;
    if (s2 === "kbs" && s3) {
      const kbId = s3;
      const rawView = s4 ?? params.get("tab");
      if (rawView === "graph")
        return { section: "kb", wsId, kbId, kbView: "wiki", wikiMode: "graph" };
      if (rawView === "search") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView: "wiki",
          wikiMode: "search",
          searchQuery: params.get("q") || undefined,
        };
      }
      if (rawView === "sync")
        return {
          section: "kb",
          wsId,
          kbId,
          kbView: "sources",
          focusSync: true,
        };
      if (rawView === "jobs") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView: "quality",
          feedbackId: params.get("feedbackId") || undefined,
        };
      }
      const kbView = normalizeKbView(rawView);
      if (kbView === "wiki") {
        const rawMode = params.get("mode");
        if (rawMode === "search") {
          return {
            section: "kb",
            wsId,
            kbId,
            kbView,
            wikiMode: "search",
            searchQuery: params.get("q") || undefined,
          };
        }
        if (rawMode === "graph")
          return { section: "kb", wsId, kbId, kbView, wikiMode: "graph" };
        return {
          section: "kb",
          wsId,
          kbId,
          kbView,
          page: params.get("page") || undefined,
          pageSection: params.get("section") || undefined,
          openProvenance:
            params.get("panel") === "provenance" ? true : undefined,
        };
      }
      if (kbView === "sources") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView,
          focusSync: params.get("focus") === "sync" ? true : undefined,
        };
      }
      if (kbView === "quality") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView,
          feedbackId: params.get("feedbackId") || undefined,
        };
      }
      if (kbView === "ask") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView,
          sessionId: params.get("session") || undefined,
        };
      }
      return { section: "kb", wsId, kbId, kbView };
    }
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
        govView: normalizeGovView(s3 ?? params.get("tab")),
      };
    if (s2 === "system") return { section: "system", wsId };
    return { section: "kbs", wsId };
  }

  return { section: "kbs", wsId: fallbackWsId };
}

export function buildAppUrl(route: AppRoute): string {
  if (route.section === "setup") return "/setup";
  if (route.section === "register") return "/register";
  if (route.section === "account") return "/account";
  if (route.section === "invite")
    return `/invite/${encodeURIComponent(route.token)}`;
  if (route.section === "login") {
    const safe = sanitizeRedirectPath(route.redirect);
    return safe
      ? `/login?${new URLSearchParams({ redirect: safe }).toString()}`
      : "/login";
  }

  const ws = encodeURIComponent(route.wsId);
  if (route.section === "kbs") return `/projects/${ws}/kbs`;
  if (route.section === "system") return `/projects/${ws}/system`;
  if (route.section === "governance")
    return `/projects/${ws}/governance/${route.govView}`;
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
    if (route.wikiMode && route.wikiMode !== "docs") {
      params.set("mode", route.wikiMode);
      if (route.wikiMode === "search" && route.searchQuery)
        params.set("q", route.searchQuery);
    } else {
      if (route.page) params.set("page", route.page);
      if (route.pageSection) params.set("section", route.pageSection);
      if (route.openProvenance) params.set("panel", "provenance");
    }
  } else if (route.kbView === "sources" && route.focusSync)
    params.set("focus", "sync");
  else if (route.kbView === "quality" && route.feedbackId)
    params.set("feedbackId", route.feedbackId);
  else if (route.kbView === "ask" && route.sessionId)
    params.set("session", route.sessionId);
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ""}`;
}
