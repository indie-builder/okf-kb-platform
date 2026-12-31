import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { searchLocalOkfBundle } from "../local-okf.js";
const SEARCH_USAGE = `Usage: okfkb search <query> [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--path <hint>] [--limit <n>] [--mode graph|bm25|exact] [--expand-hops 0|1] [--include-raw] [--trust all|current|reviewed] [--json]
Search OKF v0.3 knowledge base H2 sections with 1-hop epistemic graph, multi-field BM25, or exact retrieval (supports offline --local <dir>).`;
const MODES: readonly S.KbSearchMode[] = ["graph", "bm25", "exact"];
const parseExpandHops = (raw: string | undefined): 0 | 1 | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "0") return 0;
  if (trimmed === "1") return 1;
  throw new A.CliError(`Invalid --expand-hops "${raw}". Expected 0 or 1.`);
};
export async function searchCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "local:s kb:m workspace:s:w path:m:p limit:s:n mode:s:m expand-hops:s include-raw:b trust:s json:b help:b:h",
    SEARCH_USAGE,
  );
  if (!p) return;
  const query = p.positionals.join(" ").trim();
  if (!query)
    throw new A.CliError(`Missing <query> argument.\n\n${SEARCH_USAGE}`);
  const mode = A.parseOptEnum(p.strings.mode, MODES, "--mode") ?? "graph";
  const expandHops = parseExpandHops(p.strings["expand-hops"]);
  const includeRaw = p.booleans["include-raw"] ? true : undefined;
  const trust = A.parseOptEnum(p.strings.trust, S.KB_SEARCH_TRUST, "--trust");
  if (includeRaw && trust && trust !== "all")
    throw new A.CliError("--include-raw requires --trust all.");
  const limit = A.parseOptInt(p.strings.limit, "limit");
  const paths = p.multiStrings.path?.length ? p.multiStrings.path : undefined;
  const localDir = p.strings.local?.trim();
  const res = localDir
    ? await searchLocalOkfBundle(localDir, {
        query,
        paths,
        limit,
        mode,
        expandHops,
        includeRaw,
        trust,
      })
    : await (async () => {
        const { config, client } = await createClient();
        return client.p("/api/v1/search", S.KbSearchResponseSchema, {
          query,
          ...A.resolveKbScope(p, config),
          paths,
          limit,
          mode,
          expandHops,
          includeRaw,
          trust,
        });
      })();
  if (p.booleans.json) return A.printJson(res);
  const hopsTag = res.expandHops !== undefined ? ` hops=${res.expandHops}` : "";
  const badge = ` [${mode}${hopsTag}]`;
  if (!res.results.length)
    return A.out(`No matching sections found for "${query}"${badge}.`);
  A.out(
    `Found ${res.total} result(s) (showing ${res.results.length})${badge}:\n`,
  );
  if (res.epistemicAlerts?.length) {
    A.out("Epistemic Alerts:");
    for (const a of res.epistemicAlerts) {
      const relInfo = a.relatedTitle
        ? `${a.related} (${a.relatedTitle}${a.relatedStatus ? `, ${a.relatedStatus}` : ""})`
        : a.related;
      A.out(
        `  [${a.type.toUpperCase()}] ${a.source} ${a.direction === "inbound" ? "<-" : "->"} ${relInfo}`,
      );
    }
    A.out("");
  }
  res.results.forEach((h, i) => {
    const excerpt = h.content.replace(/\s+/gu, " ").trim().slice(0, 260);
    const flags = [
      h.trustTier && `trust: ${h.trustTier}`,
      h.isStale && "stale",
      h.status && h.status !== "stable" && `status: ${h.status}`,
      h.graphBoost !== undefined &&
        h.graphBoost > 0 &&
        `graph +${h.graphBoost.toFixed(3)}`,
      h.untrusted && "UNTRUSTED",
    ]
      .filter(Boolean)
      .map((f) => `[${f}]`)
      .join(" ");
    const viaLine = h.viaEdges?.length
      ? `   via: ${h.viaEdges.map((e) => `${e.type.toUpperCase()}(${e.direction}) <- ${e.from}`).join("; ")}`
      : false;
    A.outLines(
      `${i + 1}. ${h.page}#${h.section}  [score: ${h.score.toFixed(3)}]  [kb: ${h.kbName ? `${h.kbName} (${h.kbId})` : h.kbId}]${flags ? `  ${flags}` : ""}`,
      `   ${h.title}${h.heading ? ` > ${h.heading}` : ""}`,
      viaLine,
      excerpt && `   ${excerpt}${h.content.length > 260 ? "..." : ""}`,
      h.sources?.length ? `   sources: ${h.sources.join(", ")}` : false,
      "",
    );
  });
}
