import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ContextPackRequest } from "@okf-kb/shared";
import {
  CliError,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig } from "../config.js";
import { packLocalOkfContext } from "../local-okf.js";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_TOKENS = 6_000;
const DEFAULT_LOCAL_MAX_TOKENS = 8_000;
const MIN_MAX_TOKENS = 200;
const MAX_MAX_TOKENS = 32_000;
const MAX_GIT_DIFF_CHARS = 200_000;
const MAX_ACTIVE_FILES = 100;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

const CONTEXT_USAGE = `Usage: okfkb context [query] [--local <dir>] [--kb <kbId>] [--workspace <wsId>] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--max-pages <n>] [--no-neighbors] [--no-provenance] [--format markdown|json] [--json]

Assembles token-budgeted OKF knowledge base context for coding agents and local harnesses.
Outputs packed Markdown to stdout and a token budget summary to stderr (unless --json or --format json is set).

Options:
  --local <dir>        Pack context from a local OKF markdown directory completely offline
  --kb <kbId>          Target knowledge base ID (repeatable or comma-separated; defaults to defaultKbId)
  --workspace <wsId>   Scope context assembly to workspace ID (ignores defaultKbId unless --kb is set)
  --files <csv>        Active repo file paths (comma-separated or repeatable)
  --diff [range]       Include local git diff + changed files (staged+unstaged by default, or git diff <range>)
  --max-tokens <n>     Token budget (${MIN_MAX_TOKENS}-${MAX_MAX_TOKENS}, default: ${DEFAULT_MAX_TOKENS} remote / ${DEFAULT_LOCAL_MAX_TOKENS} local)
  --max-pages <n>      Maximum matched pages to include in local mode
  --no-neighbors       Omit 1-hop graph neighbor summaries
  --no-provenance      Omit source/claim provenance and drift notes
  --format <fmt>       Output format: markdown | json (default: markdown)
  --json               Output full structured JSON response`;

function extractDiffFlag(argv: readonly string[]): {
  useDiff: boolean;
  diffRange?: string;
  rest: string[];
} {
  const rest: string[] = [];
  let useDiff = false;
  let diffRange: string | undefined;

  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    if (token === "--diff") {
      useDiff = true;
      const next = argv[index + 1];
      if (next && !next.startsWith("-") && !/\s/u.test(next)) {
        diffRange = next;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (token.startsWith("--diff=")) {
      useDiff = true;
      const inline = token.slice("--diff=".length).trim();
      if (inline) diffRange = inline;
      index += 1;
      continue;
    }
    rest.push(token);
    index += 1;
  }

  return { useDiff, ...(diffRange ? { diffRange } : {}), rest };
}

function splitCsvValues(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  return values.flatMap((entry) =>
    entry
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

async function runGit(args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    maxBuffer: GIT_MAX_BUFFER,
  });
  return stdout;
}

async function hasGitHead(): Promise<boolean> {
  try {
    await runGit(["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

async function collectLocalGitDiff(range?: string): Promise<{
  gitDiff: string;
  changedFiles: string[];
}> {
  try {
    if (range) {
      const [diffText, nameOutput] = await Promise.all([
        runGit(["diff", range]),
        runGit(["diff", "--name-only", range]),
      ]);
      const changedFiles = nameOutput
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return { gitDiff: diffText, changedFiles };
    }

    if (await hasGitHead()) {
      const [diffText, nameOutput] = await Promise.all([
        runGit(["diff", "HEAD"]),
        runGit(["diff", "--name-only", "HEAD"]),
      ]);
      const changedFiles = nameOutput
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return { gitDiff: diffText, changedFiles };
    }

    const [stagedDiff, unstagedDiff, stagedNames, unstagedNames] =
      await Promise.all([
        runGit(["diff", "--cached"]),
        runGit(["diff"]),
        runGit(["diff", "--name-only", "--cached"]),
        runGit(["diff", "--name-only"]),
      ]);

    const gitDiff = [stagedDiff, unstagedDiff]
      .filter((part) => part.trim().length > 0)
      .join("\n");
    const changedFiles = [
      ...new Set(
        `${stagedNames}\n${unstagedNames}`
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
      ),
    ];
    return { gitDiff, changedFiles };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliError(
      `Failed to collect local git diff${range ? ` (${range})` : ""}: ${detail}`,
    );
  }
}

export async function contextCommand(argv: readonly string[]): Promise<void> {
  const { useDiff, diffRange, rest } = extractDiffFlag(argv);

  const parsed = parseCliArgs(rest, {
    local: { type: "string" },
    kb: { type: "string", multiple: true },
    workspace: { type: "string", short: "w" },
    files: { type: "string", multiple: true, short: "f" },
    "max-tokens": { type: "string" },
    "max-pages": { type: "string" },
    "no-neighbors": { type: "boolean" },
    "no-provenance": { type: "boolean" },
    format: { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${CONTEXT_USAGE}\n`);
    return;
  }

  const formatRaw = parsed.strings.format?.trim().toLowerCase();
  if (
    formatRaw !== undefined &&
    formatRaw !== "markdown" &&
    formatRaw !== "json"
  ) {
    throw new CliError(
      `Invalid --format "${parsed.strings.format}". Expected markdown or json.`,
    );
  }
  const outputJson = Boolean(parsed.booleans.json) || formatRaw === "json";

  const localDir = parsed.strings.local?.trim();
  const maxTokens = parsed.strings["max-tokens"]
    ? parsePositiveInt(parsed.strings["max-tokens"], "max-tokens")
    : localDir
      ? DEFAULT_LOCAL_MAX_TOKENS
      : DEFAULT_MAX_TOKENS;

  if (maxTokens < MIN_MAX_TOKENS || maxTokens > MAX_MAX_TOKENS) {
    throw new CliError(
      `Option --max-tokens must be between ${MIN_MAX_TOKENS} and ${MAX_MAX_TOKENS}.`,
    );
  }

  const maxPages = parsed.strings["max-pages"]
    ? parsePositiveInt(parsed.strings["max-pages"], "max-pages")
    : undefined;

  const query = parsed.positionals.join(" ").trim();
  const explicitFiles = splitCsvValues(parsed.multiStrings.files);

  let gitDiff = "";
  let diffFiles: string[] = [];
  if (useDiff) {
    const collected = await collectLocalGitDiff(diffRange);
    gitDiff = collected.gitDiff.trim();
    diffFiles = collected.changedFiles;
  }

  const activeFiles = [...new Set([...explicitFiles, ...diffFiles])].slice(
    0,
    MAX_ACTIVE_FILES,
  );

  if (!query && activeFiles.length === 0 && !gitDiff) {
    if (useDiff) {
      throw new CliError(
        `No changes found in git diff${diffRange ? ` (${diffRange})` : ""}, and no query or --files provided.`,
      );
    }
    throw new CliError(
      `Provide a [query], --files <csv>, or --diff [range].\n\n${CONTEXT_USAGE}`,
    );
  }

  const response = localDir
    ? await packLocalOkfContext(localDir, {
        ...(query ? { query } : {}),
        ...(activeFiles.length > 0 ? { activeFiles } : {}),
        ...(gitDiff ? { gitDiff: gitDiff.slice(0, MAX_GIT_DIFF_CHARS) } : {}),
        maxTokens,
        ...(maxPages !== undefined ? { maxPages } : {}),
        includeNeighbors: !parsed.booleans["no-neighbors"],
        includeProvenance: !parsed.booleans["no-provenance"],
      })
    : await (async () => {
        const config = await loadConfig();
        const explicitKbs = [
          ...new Set(splitCsvValues(parsed.multiStrings.kb)),
        ];
        const explicitWorkspace = parsed.strings.workspace?.trim();
        const effectiveKbs =
          explicitKbs.length > 0
            ? explicitKbs
            : !explicitWorkspace && config.defaultKbId
              ? [config.defaultKbId]
              : [];
        const workspaceId = explicitWorkspace || config.workspaceId;

        const payload: ContextPackRequest = {
          workspaceId,
          ...(effectiveKbs.length === 1
            ? { kbId: effectiveKbs[0], kbIds: effectiveKbs }
            : effectiveKbs.length > 1
              ? { kbIds: effectiveKbs }
              : {}),
          ...(query ? { query } : {}),
          ...(activeFiles.length > 0 ? { activeFiles } : {}),
          ...(gitDiff ? { gitDiff: gitDiff.slice(0, MAX_GIT_DIFF_CHARS) } : {}),
          maxTokens,
          includeGraphNeighbors: !parsed.booleans["no-neighbors"],
          includeProvenance: !parsed.booleans["no-provenance"],
        };

        const client = new OkfKbClient(config);
        return client.packContext(payload);
      })();

  if (outputJson) {
    printJson(response);
    return;
  }

  if (response.packedMarkdown.length > 0) {
    const out = response.packedMarkdown.endsWith("\n")
      ? response.packedMarkdown
      : `${response.packedMarkdown}\n`;
    process.stdout.write(out);
  }

  const summary = [
    `[okfkb context] ${response.budget.usedTokens}/${response.budget.maxTokens} tokens`,
    `(${response.matchedPages.length} matched, ${response.neighborPages.length} neighbors${response.budget.truncated ? ", truncated" : ""})`,
  ].join(" ");
  process.stderr.write(`${summary}\n`);

  for (const warning of response.warnings) {
    process.stderr.write(`[okfkb context] warning: ${warning}\n`);
  }
}
