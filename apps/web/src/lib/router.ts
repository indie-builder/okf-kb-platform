export type KbSubView =
  | "wiki"
  | "graph"
  | "sources"
  | "sync"
  | "jobs"
  | "search"
  | "integrations"
  | "settings";

export type GovernanceSubView = "members" | "api-keys" | "audit";

export type AppRoute =
  | { section: "kbs"; wsId: string }
  | {
      section: "kb";
      wsId: string;
      kbId: string;
      kbView: KbSubView;
      page?: string;
      pageSection?: string;
    }
  | { section: "chat"; wsId: string }
  | { section: "governance"; wsId: string; govView: GovernanceSubView }
  | { section: "system"; wsId: string };

const KB_VIEWS = new Set<KbSubView>([
  "wiki",
  "graph",
  "sources",
  "sync",
  "jobs",
  "search",
  "integrations",
  "settings",
]);

const GOV_VIEWS = new Set<GovernanceSubView>(["members", "api-keys", "audit"]);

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

  if (segments[0] === "projects" && segments[1]) {
    const wsId = segments[1];
    const sub = segments[2];
    if (sub === "kbs" && segments[3]) {
      const kbId = segments[3];
      const kbView = normalizeKbView(segments[4] ?? params.get("tab"));
      const page =
        kbView === "wiki" ? params.get("page") || undefined : undefined;
      const pageSection =
        kbView === "wiki" ? params.get("section") || undefined : undefined;
      return { section: "kb", wsId, kbId, kbView, page, pageSection };
    }
    if (sub === "chat") {
      return { section: "chat", wsId };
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
  const ws = encodeURIComponent(route.wsId);
  if (route.section === "kbs") {
    return `/projects/${ws}/kbs`;
  }
  if (route.section === "chat") {
    return `/projects/${ws}/chat`;
  }
  if (route.section === "system") {
    return `/projects/${ws}/system`;
  }
  if (route.section === "governance") {
    return `/projects/${ws}/governance/${route.govView}`;
  }
  const kb = encodeURIComponent(route.kbId);
  const basePath = `/projects/${ws}/kbs/${kb}/${route.kbView}`;
  if (route.kbView !== "wiki") {
    return basePath;
  }
  const params = new URLSearchParams();
  if (route.page) params.set("page", route.page);
  if (route.pageSection) params.set("section", route.pageSection);
  const qs = params.toString();
  return `${basePath}${qs ? `?${qs}` : ""}`;
}
