import { useEffect, useState } from "react";
import { searchKb } from "@/api";
import type { AppRoute } from "@/lib/router";
import type {
  ApiConfig,
  KbSearchTrust,
  KbSearchResult,
  KnowledgeBase,
} from "@/types";

const SCENARIO_TAGS = new Set(["business-scenario", "business-domain"]);

export const matchesKb = (kb: KnowledgeBase, query: string) =>
  [kb.name, kb.slug, kb.id, kb.description, kb.language]
    .join(" ")
    .toLowerCase()
    .includes(query.toLowerCase());

export function resolveWorkspaceHitRoute(
  wsId: string,
  hit: KbSearchResult,
): AppRoute {
  const path = hit.page.replace(/^\/+/, "");
  if (path.startsWith("faq/")) {
    return {
      section: "kb",
      wsId,
      kbId: hit.kbId,
      kbView: "search",
      searchQuery: hit.title,
    };
  }
  if (hit.tags?.some((tag) => SCENARIO_TAGS.has(tag))) {
    return {
      section: "kb",
      wsId,
      kbId: hit.kbId,
      kbView: "scenarios",
      page: hit.page,
      pageSection: hit.section,
    };
  }
  return {
    section: "kb",
    wsId,
    kbId: hit.kbId,
    kbView: "wiki",
    page: hit.page,
    pageSection: hit.section,
  };
}

export function useWorkspaceSearch(
  config: ApiConfig,
  workspaceId: string | undefined,
  query: string,
  trust: KbSearchTrust = "all",
) {
  const [attempt, refresh] = useState(0);
  const requestKey =
    query && workspaceId ? `${workspaceId}\0${trust}\0${query}` : "";
  const [search, setSearch] = useState<{
    key: string;
    hits: KbSearchResult[];
    error?: boolean;
  } | null>(null);
  useEffect(() => {
    setSearch(null);
    if (!query || !workspaceId) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void searchKb(config, {
        workspaceId,
        query,
        trust,
        includeRaw: false,
        signal: ctrl.signal,
      }).then(
        (res) => {
          if (!ctrl.signal.aborted)
            setSearch({ key: requestKey, hits: res.results });
        },
        () => {
          if (!ctrl.signal.aborted)
            setSearch({ key: requestKey, hits: [], error: true });
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, config, workspaceId, attempt, trust, requestKey]);
  return {
    search: search && search.key === requestKey ? search : null,
    retry: () => refresh((n) => n + 1),
  };
}
