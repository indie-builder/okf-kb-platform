import { CliError, formatTable, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const FACT_SWEEP_USAGE = `Usage: okfkb fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]

Sweep a stale claim across a knowledge base using tri-state classification:
  - Authoritative page: updates the claim in-place (prose only)
  - Restatement pages: refactors into a link referencing the authoritative page
  - Historical pages: strictly preserved without modification

Options:
  --target <path>    Authoritative OKF page path (required)
  --stale <text>     Stale claim text to replace (required)
  --new <text>       Replacement fact text (required)
  --kb <kbId>        Target knowledge base ID (defaults to active KB)
  --propose          Create review proposals instead of dry-run preview
  --summary <text>   Optional summary attached to created proposals
  --json             Output raw JSON
  -h, --help         Show this help`;

export async function factSweepCommand(argv: readonly string[]): Promise<void> {
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    process.stdout.write(`${FACT_SWEEP_USAGE}\n`);
    return;
  }

  const parsed = parseCliArgs(argv, {
    target: { type: "string" },
    stale: { type: "string" },
    new: { type: "string" },
    kb: { type: "string" },
    propose: { type: "boolean" },
    summary: { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${FACT_SWEEP_USAGE}\n`);
    return;
  }

  const targetPath = parsed.strings.target?.trim();
  const staleClaim = parsed.strings.stale?.trim();
  const newFact = parsed.strings.new?.trim();

  if (!targetPath || !staleClaim || !newFact) {
    throw new CliError(
      `Options --target, --stale, and --new are all required.\n\n${FACT_SWEEP_USAGE}`,
    );
  }

  const summary = parsed.strings.summary?.trim();
  const applyAsProposals = Boolean(parsed.booleans.propose);

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);
  const result = await client.factSweep(kbId, {
    targetPath,
    staleClaim,
    newFact,
    applyAsProposals,
    ...(summary ? { summary } : {}),
  });

  if (parsed.booleans.json) {
    printJson({ kbId, ...result });
    return;
  }

  const authoritative =
    result.authoritative !== undefined
      ? result.authoritative
      : (result.plannedEdits.find(
          (edit) => edit.classification === "authoritative",
        ) ?? null);
  const restatements =
    result.restatements ??
    result.plannedEdits.filter((edit) => edit.classification === "restatement");

  const modeLabel = result.applied ? "proposals created" : "dry-run preview";
  const targetLabel = result.targetTitle
    ? `${result.targetPath} (${result.targetTitle})`
    : result.targetPath;

  process.stdout.write(
    `Fact Sweep [${modeLabel}] — KB ${kbId}\n` +
      `Target: ${targetLabel}\n` +
      `Scanned: ${result.totalScanned} page(s) | Affected: ${result.totalAffected} page(s) | Historical preserved: ${result.historicalPreserved.length}\n`,
  );

  process.stdout.write("\nAuthoritative Page:\n");
  if (authoritative) {
    process.stdout.write(
      `  ${authoritative.path} (${authoritative.matchCount} match(es) updated in-place)\n`,
    );
  } else {
    process.stdout.write("  (no matching stale claim in authoritative page)\n");
  }

  process.stdout.write(
    `\nRestatement Pages Refactored (${restatements.length}):\n`,
  );
  if (restatements.length > 0) {
    const rows = restatements.map((edit) => [
      edit.path,
      String(edit.matchCount),
    ]);
    process.stdout.write(`${formatTable(["PATH", "MATCHES"], rows)}\n`);
  } else {
    process.stdout.write("  (none)\n");
  }

  process.stdout.write(
    `\nHistorical Pages Strictly Preserved (${result.historicalPreserved.length}):\n`,
  );
  if (result.historicalPreserved.length > 0) {
    const rows = result.historicalPreserved.map((record) => [
      record.path,
      record.reason,
      String(record.matchCount),
    ]);
    process.stdout.write(
      `${formatTable(["PATH", "REASON", "MATCHES"], rows)}\n`,
    );
  } else {
    process.stdout.write("  (none)\n");
  }

  if (applyAsProposals || result.createdProposals.length > 0) {
    process.stdout.write(
      `\nCreated Proposals (${result.createdProposals.length}):\n`,
    );
    if (result.createdProposals.length > 0) {
      const rows = result.createdProposals.map((proposal) => [
        proposal.id,
        proposal.path,
        proposal.status ?? "open",
      ]);
      process.stdout.write(
        `${formatTable(["PROPOSAL ID", "PATH", "STATUS"], rows)}\n`,
      );
    } else {
      process.stdout.write("  (no proposals created)\n");
    }
  }
}
