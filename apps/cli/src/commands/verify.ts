import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { errMsg } from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient, K } from "../client.js";
const execFileAsync = promisify(execFile);
const runGit = async (args: readonly string[]) =>
  (
    await execFileAsync("git", ["-c", "core.quotePath=false", ...args], {
      maxBuffer: 16 * 1024 * 1024,
    })
  ).stdout;
export function extractDiffFlag(argv: readonly string[]) {
  const rest: string[] = [];
  let useDiff = false;
  let diffRange: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (t === "--diff") {
      useDiff = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("-") && !/\s/u.test(next)) {
        diffRange = next;
        i += 1;
      }
    } else if (t.startsWith("--diff=")) {
      useDiff = true;
      diffRange = t.slice(7).trim() || diffRange;
    } else rest.push(t);
  }
  return { useDiff, diffRange, rest };
}
export async function collectLocalGitDiff(range?: string) {
  const lines = (s: string) =>
    s
      .split(/\r?\n/u)
      .map((l) => l.trim())
      .filter(Boolean);
  try {
    const target =
      range ??
      (await runGit(["rev-parse", "--verify", "HEAD"]).then(
        () => "HEAD",
        () => undefined,
      ));
    if (target) {
      const [gitDiff, names] = await Promise.all([
        runGit(["diff", target]),
        runGit(["diff", "--name-only", target]),
      ]);
      return { gitDiff, changedFiles: lines(names) };
    }
    const [sd, ud, sn, un] = await Promise.all([
      runGit(["diff", "--cached"]),
      runGit(["diff"]),
      runGit(["diff", "--name-only", "--cached"]),
      runGit(["diff", "--name-only"]),
    ]);
    return {
      gitDiff: [sd, ud].filter((p) => p.trim()).join("\n"),
      changedFiles: [...new Set(lines(`${sn}\n${un}`))],
    };
  } catch (e) {
    throw new A.CliError(
      `Failed to collect local git diff${range ? ` (${range})` : ""}: ${errMsg(e)}`,
    );
  }
}
const VERIFY_USAGE = `Usage: okfkb verify --diff [range] [--repository <provider://host/project[@branch]>] [--kb <kbId>] [--files <csv>] [--fail-on-drift] [--prompt] [--json]
You can use --files without --diff. Check local git changes or modified files for claim/source drift (exits 2 with --fail-on-drift when drift is detected).`;
const fmtEv = (uris: readonly string[]) => {
  const u = [...new Set(uris.filter(Boolean))];
  return !u.length
    ? "-"
    : u.length <= 2
      ? u.join(", ")
      : `${u.slice(0, 2).join(", ")} (+${u.length - 2})`;
};
export async function verifyCommand(argv: readonly string[]): Promise<void> {
  const { useDiff, diffRange, rest } = extractDiffFlag(argv);
  const p = A.parseOrHelp(
    rest,
    `files:m:f repository:s fail-on-drift:b prompt:b ${A.KB_OPT_SPEC}`,
    VERIFY_USAGE,
  );
  if (!p) return;
  const files = [...new Set((p.multiStrings.files ?? []).flatMap(A.splitCsv))];
  if (!useDiff && !files.length)
    throw new A.CliError(
      `Provide --diff [range] or --files <csv>.\n\n${VERIFY_USAGE}`,
    );
  const gitDiff = useDiff
    ? (await collectLocalGitDiff(diffRange)).gitDiff.slice(0, 500_000)
    : undefined;
  const { client, kbId } = await createKbClient(p.strings.kb);
  const res = await client.p(
    K(kbId, "/claims/check-diff"),
    S.CheckDiffResponseSchema,
    {
      gitDiff,
      changedFiles: files.length ? files.map((path) => ({ path })) : undefined,
      includePrompt: Boolean(p.booleans.prompt),
      repository: p.strings.repository,
    },
  );
  if (p.booleans.json) A.printJson(res);
  else if (p.booleans.prompt) {
    if (res.hasDrift && res.repairPrompt)
      process.stdout.write(
        res.repairPrompt.endsWith("\n")
          ? res.repairPrompt
          : `${res.repairPrompt}\n`,
      );
    else if (!res.hasDrift) A.err("未检测到受当前变更影响的文档或依据");
  } else if (!res.hasDrift) A.out("未检测到受当前变更影响的文档或依据");
  else {
    A.out(
      `检测到文档漂移：${res.kbName} (${res.kbId}) — ${res.totalAffectedPages} 篇受影响文档，${res.totalAffectedClaims} 条受影响依据（检查 ${res.checkedFiles.length} 个文件）\n`,
    );
    if (res.affectedScenarios?.length)
      A.out(
        A.formatTable(
          "受影响场景|业务域|负责人|关联文档",
          res.affectedScenarios.map((s) => [
            s.title,
            s.domain,
            s.owner,
            s.affectedPages.join(", "),
          ]),
        ),
      );
    A.out(
      A.formatTable(
        "文档路径|受影响依据|证据 URI|建议操作",
        res.affectedPages.map((pg) => [
          pg.path,
          String(pg.affectedClaims.length),
          fmtEv(
            pg.affectedClaims.length
              ? pg.affectedClaims.map((c) => c.evidenceUri)
              : pg.matchedSources,
          ),
          pg.suggestedAction,
        ]),
      ),
    );
  }
  if (p.booleans["fail-on-drift"] && res.hasDrift) process.exitCode = 2;
}
