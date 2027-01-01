import * as A from "../args.js";
import { createKbClient } from "../client.js";
const FACT_SWEEP_USAGE = `Usage: okfkb fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]
Tri-state fact sweep: authoritative updated in-place, restatement refactored to link, historical preserved.`;
export async function factSweepCommand(argv: readonly string[]): Promise<void> {
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help")
    return A.out(FACT_SWEEP_USAGE);
  const p = A.parseOrHelp(
    argv,
    `target:s stale:s new:s propose:b summary:s ${A.KB_OPT_SPEC}`,
    FACT_SWEEP_USAGE,
  );
  if (!p) return;
  const [targetPath, staleClaim, newFact] = [
    p.strings.target?.trim(),
    p.strings.stale?.trim(),
    p.strings.new?.trim(),
  ];
  if (!targetPath || !staleClaim || !newFact)
    throw new A.CliError(
      `Options --target, --stale, and --new are all required.\n\n${FACT_SWEEP_USAGE}`,
    );
  const applyAsProposals = Boolean(p.booleans.propose);
  const { client, kbId } = await createKbClient(p.strings.kb);
  const { body: res } = await client.rpc.kbs.runFactSweep({
    params: { kbId },
    body: {
      targetPath,
      staleClaim,
      newFact,
      applyAsProposals,
      summary: p.strings.summary?.trim() || undefined,
    },
  });
  if (p.booleans.json) return A.printJson(res);
  const hist = res.historicalPreserved;
  const props = res.createdProposals;
  const auth = res.authoritative;
  const restatements = res.restatements;
  const sec = (
    title: string,
    hdrs: string,
    rows: string[][],
    empty = "  (none)",
  ) =>
    `\n${title} (${rows.length}):\n${rows.length ? A.formatTable(hdrs, rows) : empty}`;
  A.outLines(
    `Fact Sweep [${res.applied ? "proposals created" : "dry-run preview"}] — KB ${kbId}`,
    `Target: ${res.targetTitle ? `${res.targetPath} (${res.targetTitle})` : res.targetPath}`,
    `Scanned: ${res.totalScanned} page(s) | Affected: ${res.totalAffected} page(s) | Historical preserved: ${hist.length}`,
    `\nAuthoritative Page:\n  ${auth ? `${auth.path} (${auth.matchCount} match(es) updated in-place)` : "(no matching stale claim in authoritative page)"}`,
    sec(
      "Restatement Pages Refactored",
      "PATH|MATCHES",
      restatements.map((e) => [e.path, String(e.matchCount)]),
    ),
    sec(
      "Historical Pages Strictly Preserved",
      "PATH|REASON|MATCHES",
      hist.map((r) => [r.path, r.reason, String(r.matchCount)]),
    ),
    (applyAsProposals || props.length > 0) &&
      sec(
        "Created Proposals",
        "PROPOSAL ID|PATH|STATUS",
        props.map((pr) => [pr.id, pr.path, pr.status]),
        "  (no proposals created)",
      ),
  );
}
