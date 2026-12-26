export type KbDetailTab = "wiki" | "sources" | "graph" | "search" | "settings";
export type GovernanceTab = "members" | "keys" | "mcp" | "audit";

export type AppRoute =
  | { section: "kbs"; wsId: string }
  | {
      section: "kb-detail";
      wsId: string;
      kbId: string;
      kbTab: KbDetailTab;
      page?: string;
      pageSection?: string;
    }
  | { section: "chat"; wsId: string }
  | { section: "governance"; wsId: string; govTab: GovernanceTab }
  | { section: "system"; wsId: string };

const KB_TABS = new Set<KbDetailTab>([
  "wiki",
  "sources",
  "graph",
  "search",
  "settings",
]);
const GOV_TABS = new Set<GovernanceTab>(["members", "keys", "mcp", "audit"]);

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
      const rawTab = params.get("tab") ?? "wiki";
      const kbTab: KbDetailTab = KB_TABS.has(rawTab as KbDetailTab)
        ? (rawTab as KbDetailTab)
        : "wiki";
      const page = params.get("page") || undefined;
      const pageSection = params.get("section") || undefined;
      return { section: "kb-detail", wsId, kbId, kbTab, page, pageSection };
    }
    if (sub === "chat") {
      return { section: "chat", wsId };
    }
    if (sub === "governance") {
      const rawTab = params.get("tab") ?? "members";
      const govTab: GovernanceTab = GOV_TABS.has(rawTab as GovernanceTab)
        ? (rawTab as GovernanceTab)
        : "members";
      return { section: "governance", wsId, govTab };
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
    const query =
      route.govTab === "members"
        ? ""
        : `?tab=${encodeURIComponent(route.govTab)}`;
    return `/projects/${ws}/governance${query}`;
  }
  const kb = encodeURIComponent(route.kbId);
  const params = new URLSearchParams();
  if (route.kbTab !== "wiki") params.set("tab", route.kbTab);
  if (route.page) params.set("page", route.page);
  if (route.pageSection) params.set("section", route.pageSection);
  const qs = params.toString();
  return `/projects/${ws}/kbs/${kb}${qs ? `?${qs}` : ""}`;
}
