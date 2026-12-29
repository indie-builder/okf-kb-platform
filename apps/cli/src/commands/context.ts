import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { packLocalOkfContext } from "../local-okf.js";
import { collectLocalGitDiff, extractDiffFlag } from "./verify.js";
const CONTEXT_USAGE = `Usage: okfkb context [query] [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--max-pages <n>] [--no-neighbors] [--no-provenance] [--format markdown|json] [--json]
Pack token-budgeted OKF context Markdown to stdout (summary to stderr; supports offline --local <dir>).`;
export async function contextCommand(argv: readonly string[]): Promise<void> {
  const { useDiff, diffRange, rest } = extractDiffFlag(argv);
  const p = A.parseOrHelp(
    rest,
    "local:s kb:m workspace:s:w files:m:f max-tokens:s max-pages:s no-neighbors:b no-provenance:b format:s json:b help:b:h",
    CONTEXT_USAGE,
  );
  if (!p) return;
  const fmt = A.parseOptEnum(
    p.strings.format,
    ["markdown", "json"] as const,
    "--format",
  );
  const outputJson = Boolean(p.booleans.json) || fmt === "json";
  const localDir = p.strings.local?.trim();
  const maxTokens =
    A.parseOptInt(p.strings["max-tokens"], "max-tokens") ??
    (localDir ? 8_000 : 6_000);
  if (maxTokens < 200 || maxTokens > 32_000)
    throw new A.CliError("Option --max-tokens must be between 200 and 32000.");
  const maxPages = A.parseOptInt(p.strings["max-pages"], "max-pages");
  const query = p.positionals.join(" ").trim();
  const explicitFiles = (p.multiStrings.files ?? []).flatMap(A.splitCsv);
  let gitDiff = "";
  let diffFiles: string[] = [];
  if (useDiff) {
    const col = await collectLocalGitDiff(diffRange);
    [gitDiff, diffFiles] = [col.gitDiff.trim(), col.changedFiles];
  }
  const activeFiles = [...new Set([...explicitFiles, ...diffFiles])].slice(
    0,
    100,
  );
  if (!query && !activeFiles.length && !gitDiff)
    throw new A.CliError(
      useDiff
        ? `No changes found in git diff${diffRange ? ` (${diffRange})` : ""}, and no query or --files provided.`
        : `Provide a [query], --files <csv>, or --diff [range].\n\n${CONTEXT_USAGE}`,
    );
  const common = {
    query: query || undefined,
    activeFiles: activeFiles.length ? activeFiles : undefined,
    gitDiff: gitDiff ? gitDiff.slice(0, 200_000) : undefined,
    maxTokens,
    includeProvenance: !p.booleans["no-provenance"],
  };
  const res = localDir
    ? await packLocalOkfContext(localDir, {
        ...common,
        maxPages,
        includeNeighbors: !p.booleans["no-neighbors"],
      })
    : await (async () => {
        const { config, client } = await createClient();
        return client.p("/api/v1/context/pack", S.ContextPackResponseSchema, {
          ...A.resolveKbScope(p, config, true),
          ...common,
          includeGraphNeighbors: !p.booleans["no-neighbors"],
        });
      })();
  if (outputJson) return A.printJson(res);
  if (res.packedMarkdown)
    process.stdout.write(
      res.packedMarkdown.endsWith("\n")
        ? res.packedMarkdown
        : `${res.packedMarkdown}\n`,
    );
  A.err(
    `[okfkb context] ${res.budget.usedTokens}/${res.budget.maxTokens} tokens (${res.matchedPages.length} matched, ${res.neighborPages.length} neighbors${res.budget.truncated ? ", truncated" : ""})`,
  );
  for (const w of res.warnings) A.err(`[okfkb context] warning: ${w}`);
}
