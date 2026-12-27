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

function normalizeKbView(raw: string | null | undefined): KbSubView {
  if (!raw) return "wiki";
  return KB_VIEWS.has(raw as KbSubView) ? (raw as KbSubView) : "wiki";
}

function normalizeGovView(raw: string | null | undefined): GovernanceSubView {
  if (!raw) return "members";
  if (raw === "keys" || raw === "integrations" || raw === "mcp") {
    return "api-keys";
  }
  return GOV_VIEWS.has(raw as GovernanceSubView)
    ? (raw as GovernanceSubView)
    : "members";
}

export function sanitizeRedirectPath(
  raw: string | null | undefined,
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return undefined;
  }
  if (
    trimmed.startsWith("/login") ||
    trimmed.startsWith("/register") ||
    trimmed.startsWith("/setup")
  ) {
    return undefined;
  }
  return trimmed;
}

export function isStandaloneAuthRoute(route: AppRoute): boolean {
  return (
    route.section === "setup" ||
    route.section === "login" ||
    route.section === "register" ||
    route.section === "invite"
  );
}

export function getRouteWsId(
  route: AppRoute,
  fallbackWsId = "ws-default",
): string {
  if ("wsId" in route && route.wsId) {
    return route.wsId;
  }
  return fallbackWsId;
}

export function parseAppRoute(
  pathname: string,
  search: string,
  fallbackWsId = "ws-default",
): AppRoute {
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
  const params = new URLSearchParams(search);

  if (segments[0] === "setup") {
    return { section: "setup" };
  }
  if (segments[0] === "login") {
    return {
      section: "login",
      redirect: sanitizeRedirectPath(params.get("redirect")),
    };
  }
  if (segments[0] === "register") {
    return { section: "register" };
  }
  if (segments[0] === "invite" && segments[1]) {
    return { section: "invite", token: segments[1] };
  }
  if (segments[0] === "account") {
    return { section: "account", wsId: fallbackWsId };
  }

  if (segments[0] === "projects" && segments[1]) {
    const wsId = segments[1];
    const sub = segments[2];
    if (sub === "kbs" && segments[3]) {
      const kbId = segments[3];
      const rawView = segments[4] ?? params.get("tab");
      if (rawView === "graph") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView: "wiki",
          wikiMode: "graph",
        };
      }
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
      if (rawView === "sync") {
        return {
          section: "kb",
          wsId,
          kbId,
          kbView: "sources",
          focusSync: true,
        };
      }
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
        const wikiMode: WikiMode | undefined =
          rawMode === "search" || rawMode === "graph" ? rawMode : undefined;
        if (wikiMode === "search") {
          return {
            section: "kb",
            wsId,
            kbId,
            kbView,
            wikiMode,
            searchQuery: params.get("q") || undefined,
          };
        }
        if (wikiMode === "graph") {
          return { section: "kb", wsId, kbId, kbView, wikiMode };
        }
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
    if (sub === "chat") {
      if (segments[3] === "shared" && segments[4]) {
        return { section: "chat", wsId, shareToken: segments[4] };
      }
      const kbId = params.get("kbId") || undefined;
      const sessionId = params.get("session") || undefined;
      return { section: "chat", wsId, kbId, sessionId };
    }
    if (sub === "governance") {
      const govView = normalizeGovView(segments[3] ?? params.get("tab"));
      return { section: "governance", wsId, govView };
    }
    if (sub === "system") {
      return { section: "system", wsId };
    }
    return { section: "kbs", wsId };
  }

  return { section: "kbs", wsId: fallbackWsId };
}

export function buildAppUrl(route: AppRoute): string {
  if (route.section === "setup") {
    return "/setup";
  }
  if (route.section === "login") {
    const safeRedirect = sanitizeRedirectPath(route.redirect);
    if (!safeRedirect) return "/login";
    const params = new URLSearchParams({ redirect: safeRedirect });
    return `/login?${params.toString()}`;
  }
  if (route.section === "register") {
    return "/register";
  }
  if (route.section === "invite") {
    return `/invite/${encodeURIComponent(route.token)}`;
  }
  if (route.section === "account") {
    return "/account";
  }

  const ws = encodeURIComponent(route.wsId);
  if (route.section === "kbs") {
    return `/projects/${ws}/kbs`;
  }
  if (route.section === "chat") {
    if (route.shareToken) {
      return `/projects/${ws}/chat/shared/${encodeURIComponent(route.shareToken)}`;
    }
    const params = new URLSearchParams();
    if (route.kbId) params.set("kbId", route.kbId);
    if (route.sessionId) params.set("session", route.sessionId);
    const qs = params.toString();
    return `/projects/${ws}/chat${qs ? `?${qs}` : ""}`;
  }
  if (route.section === "system") {
    return `/projects/${ws}/system`;
  }
  if (route.section === "governance") {
    return `/projects/${ws}/governance/${route.govView}`;
  }
  const kb = encodeURIComponent(route.kbId);
  const basePath = `/projects/${ws}/kbs/${kb}/${route.kbView}`;
  const params = new URLSearchParams();
  if (route.kbView === "wiki") {
    if (route.wikiMode && route.wikiMode !== "docs") {
      params.set("mode", route.wikiMode);
      if (route.wikiMode === "search" && route.searchQuery) {
        params.set("q", route.searchQuery);
      }
    } else {
      if (route.page) params.set("page", route.page);
      if (route.pageSection) params.set("section", route.pageSection);
      if (route.openProvenance) params.set("panel", "provenance");
    }
  } else if (route.kbView === "sources") {
    if (route.focusSync) params.set("focus", "sync");
  } else if (route.kbView === "quality") {
    if (route.feedbackId) params.set("feedbackId", route.feedbackId);
  } else if (route.kbView === "ask") {
    if (route.sessionId) params.set("session", route.sessionId);
  }
  const qs = params.toString();
  return `${basePath}${qs ? `?${qs}` : ""}`;
}
