import { useEffect, useState } from "react";
import { searchKb } from "@/api";
import type {
  ApiConfig,
  KbSearchTrust,
  KbSearchResult,
  KnowledgeBase,
} from "@/types";

export const matchesKb = (kb: KnowledgeBase, query: string) =>
  [kb.name, kb.slug, kb.id, kb.description, kb.language]
    .join(" ")
    .toLowerCase()
    .includes(query.toLowerCase());

export function useWorkspaceSearch(
  config: ApiConfig,
  workspaceId: string | undefined,
  query: string,
  trust: KbSearchTrust = "all",
) {
  const [attempt, refresh] = useState(0);
  const [search, setSearch] = useState<{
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
          if (!ctrl.signal.aborted) setSearch({ hits: res.results });
        },
        () => {
          if (!ctrl.signal.aborted) setSearch({ hits: [], error: true });
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, config, workspaceId, attempt, trust]);
  return { search, retry: () => refresh((n) => n + 1) };
}
