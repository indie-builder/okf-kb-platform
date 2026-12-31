import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { packLocalOkfContext } from "../local-okf.js";
import { collectLocalGitDiff, extractDiffFlag } from "./verify.js";
const CONTEXT_USAGE = `Usage: okfkb context [query] [--scenarios | --scenario <path>] [--chain <id>] [--environment <env>] [--include-shared | --no-shared] [--expand-dependencies] [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--repository <provider://host/project[@branch]>] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--max-pages <n>] [--trust all|current|reviewed] [--no-neighbors] [--no-provenance] [--format markdown|json] [--json]
Pack token-budgeted OKF context Markdown to stdout (summary to stderr; supports offline --local <dir>).`;
export async function contextCommand(argv: readonly string[]): Promise<void> {
  const { useDiff, diffRange, rest } = extractDiffFlag(argv);
  const p = A.parseOrHelp(
    rest,
    "scenarios:b scenario:s chain:s include-shared:b no-shared:b expand-dependencies:b environment:s repository:s local:s kb:m workspace:s:w files:m:f max-tokens:s max-pages:s trust:s no-neighbors:b no-provenance:b format:s json:b help:b:h",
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
  const scenario = p.strings.scenario?.trim();
  const scenariosOnly = Boolean(p.booleans.scenarios);
  if (scenario && scenariosOnly)
    throw new A.CliError("Use --scenarios or --scenario, not both.");
  if (p.booleans["include-shared"] && p.booleans["no-shared"])
    throw new A.CliError("Use --include-shared or --no-shared, not both.");
  if (!scenario && !scenariosOnly && !query && !activeFiles.length && !gitDiff)
    throw new A.CliError(
      useDiff
        ? `No changes found in git diff${diffRange ? ` (${diffRange})` : ""}, and no query or --files provided.`
        : `Provide a [query], --files <csv>, or --diff [range].\n\n${CONTEXT_USAGE}`,
    );
  const includeShared = p.booleans["no-shared"]
    ? false
    : "include-shared" in p.booleans
      ? p.booleans["include-shared"]
      : undefined;
  const expandDependencies =
    "expand-dependencies" in p.booleans
      ? p.booleans["expand-dependencies"]
      : undefined;
  const common = {
    trust: A.parseOptEnum(p.strings.trust, S.KB_SEARCH_TRUST, "--trust"),
    query: query || undefined,
    scenario,
    scenariosOnly,
    repository: p.strings.repository,
    activeFiles: activeFiles.length ? activeFiles : undefined,
    gitDiff: gitDiff ? gitDiff.slice(0, 200_000) : undefined,
    maxTokens,
    includeProvenance: !p.booleans["no-provenance"],
    chain: p.strings.chain?.trim() || undefined,
    includeShared,
    expandDependencies,
    environment: p.strings.environment?.trim() || undefined,
  };
  const localOpts = {
    ...common,
    rootKbId: (p.multiStrings.kb ?? []).flatMap(A.splitCsv)[0],
    maxPages,
    includeNeighbors: !p.booleans["no-neighbors"],
  };
  const res = localDir
    ? await packLocalOkfContext(localDir, localOpts)
    : await (async () => {
        const { config, client } = await createClient();
        return client.packContext({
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
