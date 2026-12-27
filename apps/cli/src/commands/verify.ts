import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CheckDiffRequest } from "@okf-kb/shared";
import { CliError, formatTable, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_GIT_DIFF_CHARS = 500_000;

const VERIFY_USAGE = `Usage: okfkb verify --diff [range] [--kb <kbId>] [--files <csv>] [--fail-on-drift] [--prompt] [--json]

Checks whether local git changes or modified files drift against grounded OKF claims and sources.

Options:
  --diff [range]     Collect local git diff (staged+unstaged by default, or git diff <range>)
  --kb <kbId>        Target knowledge base ID (defaults to defaultKbId)
  --files <csv>      Changed file paths (comma-separated or repeatable)
  --fail-on-drift    Exit with code 2 when drift is detected (for pre-push hooks & CI)
  --prompt           Print a ready-to-paste Coding Agent repair prompt directly to stdout
  --json             Output full structured CheckDiffResponse JSON`;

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

async function collectGitDiff(range?: string): Promise<string> {
  try {
    if (range) {
      return await runGit(["diff", range]);
    }
    if (await hasGitHead()) {
      return await runGit(["diff", "HEAD"]);
    }
    const [staged, unstaged] = await Promise.all([
      runGit(["diff", "--cached"]),
      runGit(["diff"]),
    ]);
    return [staged, unstaged]
      .filter((part) => part.trim().length > 0)
      .join("\n");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliError(
      `Failed to collect local git diff${range ? ` (${range})` : ""}: ${detail}`,
    );
  }
}

function formatEvidenceList(uris: readonly string[]): string {
  const unique = [...new Set(uris.filter((uri) => uri.length > 0))];
  if (unique.length === 0) return "-";
  if (unique.length <= 2) return unique.join(", ");
  return `${unique.slice(0, 2).join(", ")} (+${unique.length - 2})`;
}

export async function verifyCommand(argv: readonly string[]): Promise<void> {
  const { useDiff, diffRange, rest } = extractDiffFlag(argv);

  const parsed = parseCliArgs(rest, {
    kb: { type: "string" },
    files: { type: "string", multiple: true, short: "f" },
    "fail-on-drift": { type: "boolean" },
    prompt: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${VERIFY_USAGE}\n`);
    return;
  }

  const explicitFiles = [...new Set(splitCsvValues(parsed.multiStrings.files))];
  if (!useDiff && explicitFiles.length === 0) {
    throw new CliError(
      `Provide --diff [range] or --files <csv>.\n\n${VERIFY_USAGE}`,
    );
  }

  const gitDiff = useDiff
    ? (await collectGitDiff(diffRange)).slice(0, MAX_GIT_DIFF_CHARS)
    : undefined;

  const changedFiles = explicitFiles.map((filePath) => ({ path: filePath }));
  const payload: CheckDiffRequest = {
    ...(gitDiff !== undefined ? { gitDiff } : {}),
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    includePrompt: Boolean(parsed.booleans.prompt),
  };

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);
  const response = await client.checkDiffDrift(kbId, payload);

  if (parsed.booleans.json) {
    printJson(response);
  } else if (parsed.booleans.prompt) {
    if (response.hasDrift && response.repairPrompt) {
      const promptText = response.repairPrompt.endsWith("\n")
        ? response.repairPrompt
        : `${response.repairPrompt}\n`;
      process.stdout.write(promptText);
    } else if (!response.hasDrift) {
      process.stderr.write("未检测到受当前变更影响的文档或依据\n");
    }
  } else if (!response.hasDrift) {
    process.stdout.write("未检测到受当前变更影响的文档或依据\n");
  } else {
    process.stdout.write(
      `检测到文档漂移：${response.kbName} (${response.kbId}) — ${response.totalAffectedPages} 篇受影响文档，${response.totalAffectedClaims} 条受影响依据（检查 ${response.checkedFiles.length} 个文件）\n\n`,
    );
    const rows = response.affectedPages.map((page) => {
      const evidenceUris =
        page.affectedClaims.length > 0
          ? page.affectedClaims.map((claim) => claim.evidenceUri)
          : page.matchedSources;
      return [
        page.path,
        String(page.affectedClaims.length),
        formatEvidenceList(evidenceUris),
        page.suggestedAction,
      ];
    });
    process.stdout.write(
      `${formatTable(["文档路径", "受影响依据", "证据 URI", "建议操作"], rows)}\n`,
    );
  }

  if (parsed.booleans["fail-on-drift"] && response.hasDrift) {
    process.exitCode = 2;
  }
}
