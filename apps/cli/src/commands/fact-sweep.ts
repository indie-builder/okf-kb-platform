import * as A from "../args.js";
import { createKbClient, K } from "../client.js";
const FACT_SWEEP_USAGE = `Usage: okfkb fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]
Tri-state fact sweep: authoritative updated in-place, restatement refactored to link, historical preserved.`;
type SweepEdit = {
  path: string;
  classification: "authoritative" | "restatement";
  matchCount: number;
};
type SweepRes = {
  applied?: boolean;
  targetPath: string;
  targetTitle?: string;
  totalScanned?: number;
  totalAffected?: number;
  authoritative?: SweepEdit | null;
  restatements?: SweepEdit[];
  plannedEdits?: SweepEdit[];
  historicalPreserved?: Array<{
    path: string;
    reason: string;
    matchCount: number;
  }>;
  createdProposals?: Array<{ id: string; path: string; status?: string }>;
};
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
  const res = await client.p<SweepRes>(K(kbId, "/facts/sweep"), undefined, {
    targetPath,
    staleClaim,
    newFact,
    applyAsProposals,
    summary: p.strings.summary?.trim() || undefined,
  });
  if (p.booleans.json) return A.printJson({ kbId, ...res });
  const planned = res.plannedEdits ?? [];
  const hist = res.historicalPreserved ?? [];
  const props = res.createdProposals ?? [];
  const auth =
    res.authoritative !== undefined
      ? res.authoritative
      : (planned.find((e) => e.classification === "authoritative") ?? null);
  const restatements =
    res.restatements ??
    planned.filter((e) => e.classification === "restatement");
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
    `Scanned: ${res.totalScanned ?? 0} page(s) | Affected: ${res.totalAffected ?? 0} page(s) | Historical preserved: ${hist.length}`,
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
        props.map((pr) => [pr.id, pr.path, pr.status ?? "open"]),
        "  (no proposals created)",
      ),
  );
}
