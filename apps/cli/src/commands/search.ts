import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { searchLocalOkfBundle } from "../local-okf.js";
const SEARCH_USAGE = `Usage: okfkb search <query> [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--path <hint>] [--limit <n>] [--mode bm25|exact|hybrid] [--json]
Search OKF v0.3 knowledge base H2 sections with BM25, exact, or hybrid retrieval (supports offline --local <dir>).`;
const MODES: readonly S.KbSearchMode[] = ["bm25", "exact", "hybrid"];
export async function searchCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "local:s kb:m workspace:s:w path:m:p limit:s:n mode:s:m json:b help:b:h",
    SEARCH_USAGE,
  );
  if (!p) return;
  const query = p.positionals.join(" ").trim();
  if (!query)
    throw new A.CliError(`Missing <query> argument.\n\n${SEARCH_USAGE}`);
  const mode = A.parseOptEnum(p.strings.mode, MODES, "--mode");
  const limit = A.parseOptInt(p.strings.limit, "limit");
  const paths = p.multiStrings.path?.length ? p.multiStrings.path : undefined;
  const localDir = p.strings.local?.trim();
  let localMode = mode;
  if (localDir && mode === "hybrid") {
    A.err(
      "Local offline search does not use remote embeddings; falling back to bm25.",
    );
    localMode = "bm25";
  }
  const res = localDir
    ? await searchLocalOkfBundle(localDir, {
        query,
        paths,
        limit,
        mode: localMode,
      })
    : await (async () => {
        const { config, client } = await createClient();
        return client.p("/api/v1/search", S.KbSearchResponseSchema, {
          query,
          ...A.resolveKbScope(p, config),
          paths,
          limit,
          mode,
        });
      })();
  if (p.booleans.json) return A.printJson(res);
  const badge = res.hybridUsed
    ? res.reranked
      ? " [hybrid+rerank]"
      : " [hybrid]"
    : "";
  if (!res.results.length)
    return A.out(`No matching sections found for "${query}"${badge}.`);
  A.out(
    `Found ${res.total} result(s) (showing ${res.results.length})${badge}:\n`,
  );
  res.results.forEach((h, i) => {
    const excerpt = h.content.replace(/\s+/gu, " ").trim().slice(0, 260);
    A.outLines(
      `${i + 1}. ${h.page}#${h.section}  [score: ${h.score.toFixed(3)}]  [kb: ${h.kbName ? `${h.kbName} (${h.kbId})` : h.kbId}]`,
      `   ${h.title}${h.heading ? ` > ${h.heading}` : ""}`,
      excerpt && `   ${excerpt}${h.content.length > 260 ? "..." : ""}`,
      h.sources?.length ? `   sources: ${h.sources.join(", ")}` : false,
      "",
    );
  });
}
