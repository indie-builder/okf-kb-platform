import type { KbSearchMode } from "@okf-kb/shared";
import {
  CliError,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient, type SearchPayload } from "../client.js";
import { loadConfig } from "../config.js";
import { searchLocalOkfBundle } from "../local-okf.js";

const SEARCH_USAGE = `Usage: okfkb search <query> [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--path <hint>] [--limit <n>] [--mode bm25|exact|hybrid] [--json]

Searches OKF v0.3 knowledge base H2 sections with BM25 + CJK ranking, exact substring matching, or hybrid semantic retrieval.

Options:
  --local <dir>        Search a local OKF markdown directory completely offline
  --kb <kbId>          Filter to knowledge base ID (repeatable; defaults to defaultKbId)
  --workspace <wsId>   Scope search to workspace ID (ignores defaultKbId unless --kb is set)
  --path <hint>        Boost results citing source path hint (repeatable)
  --limit <n>          Maximum number of results (1-20)
  --mode <mode>        Search mode: bm25 | exact | hybrid (default: bm25)
  --json               Output raw JSON`;

const SEARCH_MODE_MAP: Record<string, KbSearchMode> = {
  bm25: "bm25",
  exact: "exact",
  hybrid: "hybrid",
};

export async function searchCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    local: { type: "string" },
    kb: { type: "string", multiple: true },
    workspace: { type: "string", short: "w" },
    path: { type: "string", multiple: true, short: "p" },
    limit: { type: "string", short: "n" },
    mode: { type: "string", short: "m" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${SEARCH_USAGE}\n`);
    return;
  }

  const query = parsed.positionals.join(" ").trim();
  if (!query) {
    throw new CliError(`Missing <query> argument.\n\n${SEARCH_USAGE}`);
  }

  let mode: KbSearchMode | undefined;
  if (parsed.strings.mode) {
    mode = SEARCH_MODE_MAP[parsed.strings.mode.toLowerCase()];
    if (!mode) {
      throw new CliError(
        `Invalid --mode "${parsed.strings.mode}". Expected --mode bm25|exact|hybrid.`,
      );
    }
  }

  const limit = parsed.strings.limit
    ? parsePositiveInt(parsed.strings.limit, "limit")
    : undefined;
  const paths = parsed.multiStrings.path;
  const localDir = parsed.strings.local?.trim();

  let localMode = mode;
  if (localDir && mode === "hybrid") {
    process.stderr.write(
      "Local offline search does not use remote embeddings; falling back to bm25.\n",
    );
    localMode = "bm25";
  }

  const response = localDir
    ? await searchLocalOkfBundle(localDir, {
        query,
        ...(paths && paths.length > 0 ? { paths } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(localMode ? { mode: localMode } : {}),
      })
    : await (async () => {
        const config = await loadConfig();
        const explicitKbs = parsed.multiStrings.kb ?? [];
        const explicitWorkspace = parsed.strings.workspace?.trim();
        const effectiveKbs =
          explicitKbs.length > 0
            ? explicitKbs
            : !explicitWorkspace && config.defaultKbId
              ? [config.defaultKbId]
              : [];
        const workspaceId = explicitWorkspace || config.workspaceId;

        const payload: SearchPayload = {
          query,
          workspaceId,
          ...(effectiveKbs.length === 1
            ? { kbId: effectiveKbs[0], kbIds: effectiveKbs }
            : effectiveKbs.length > 1
              ? { kbIds: effectiveKbs }
              : {}),
          ...(paths && paths.length > 0 ? { paths } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(mode ? { mode } : {}),
        };

        const client = new OkfKbClient(config);
        return client.search(payload);
      })();

  if (parsed.booleans.json) {
    printJson(response);
    return;
  }

  const hybridBadge = response.hybridUsed
    ? response.reranked
      ? " [hybrid+rerank]"
      : " [hybrid]"
    : "";

  if (response.results.length === 0) {
    process.stdout.write(
      `No matching sections found for "${query}"${hybridBadge}.\n`,
    );
    return;
  }

  process.stdout.write(
    `Found ${response.total} result(s) (showing ${response.results.length})${hybridBadge}:\n\n`,
  );

  for (let i = 0; i < response.results.length; i += 1) {
    const hit = response.results[i];
    const ref = `${hit.page}#${hit.section}`;
    const kbLabel = hit.kbName ? `${hit.kbName} (${hit.kbId})` : hit.kbId;
    const excerpt = hit.content.replace(/\s+/gu, " ").trim().slice(0, 260);
    const lines = [
      `${i + 1}. ${ref}  [score: ${hit.score.toFixed(3)}]  [kb: ${kbLabel}]`,
      `   ${hit.title}${hit.heading ? ` > ${hit.heading}` : ""}`,
      ...(excerpt
        ? [`   ${excerpt}${hit.content.length > 260 ? "..." : ""}`]
        : []),
      ...(hit.sources && hit.sources.length > 0
        ? [`   sources: ${hit.sources.join(", ")}`]
        : []),
    ];
    process.stdout.write(`${lines.join("\n")}\n\n`);
  }
}
