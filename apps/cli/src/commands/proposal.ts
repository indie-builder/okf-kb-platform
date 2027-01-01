import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient, toContractPaginationQuery } from "../client.js";
const USAGE = `Usage: okfkb proposal <subcommand> [options]
Subcommands:
  create <pagePath> [--file <mdPath> | --stdin] [--summary <text>] [--base-version <hash>] [--kb <kbId>] [--json]
  list [--status open|approved|rejected|superseded|all] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--kb <kbId>] [--json]
  approve <proposalId> [--note <text>] [--force] [--kb <kbId>] [--json]  |  reject <proposalId> [--note <text>] [--kb <kbId>] [--json]
  rebase <proposalId> [--kb <kbId>] [--json]`;
export async function proposalCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "proposal", {
    create: `file:s:f stdin:b summary:s:s base-version:s ${A.KB_OPT_SPEC}`,
    list: `status:s ${A.KB_PAGE_OPT_SPEC}`,
    approve: `note:s:n force:b ${A.KB_OPT_SPEC}`,
    reject: `note:s:n ${A.KB_OPT_SPEC}`,
    rebase: A.KB_OPT_SPEC,
  });
  if (!m) return;
  const { sub, p, s, b, pos } = m;
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "create") {
    const pagePath = A.reqPos(pos, `Page <pagePath> is required.\n\n${USAGE}`);
    const markdown = await A.readMarkdownInput(p, USAGE);
    if (!markdown.trim())
      throw new A.CliError("Proposal Markdown content cannot be empty.");
    const { proposal: pr } = await client.rpc.kbs.createProposal({
      params: { kbId },
      body: {
        path: pagePath,
        markdown,
        summary: s.summary?.trim() || undefined,
        baseVersionHash: s["base-version"]?.trim() || undefined,
      },
    });
    return b.json
      ? A.printJson({ kbId, proposal: pr })
      : A.out(
          `Created proposal ${pr.id} for ${pr.path} [${pr.status}]${pr.lintWarnings.length ? ` (${pr.lintWarnings.length} lint warning(s))` : ""}`,
        );
  }
  if (sub === "list") {
    const status = A.parseOptEnum(
      s.status,
      [...S.KB_PROPOSAL_STATUSES, "all"] as const,
      "--status",
    );
    const pgQuery = toContractPaginationQuery(A.parsePagination(s));
    const res = await client.rpc.kbs.listProposals({
      params: { kbId },
      query:
        pgQuery || status !== undefined
          ? { ...pgQuery, ...(status !== undefined ? { status } : {}) }
          : undefined,
    });
    if (b.json) return A.printJson({ kbId, ...res });
    A.out(
      res.items.length
        ? A.formatTable(
            "ID|STATUS|PATH|PROPOSER|SUMMARY|UPDATED",
            res.items.map((i) => [
              i.id,
              i.status,
              i.path,
              i.proposerEmail ??
                (i.proposerKeyId ? `key:${i.proposerKeyId}` : i.proposerKind),
              A.trunc(i.summary, 48),
              i.updatedAt,
            ]),
          )
        : `No proposals found in KB ${kbId}${status ? ` (status: ${status})` : ""}.`,
    );
    return A.out(
      `${A.formatPaginationFooter(res.pagination)} (open: ${res.openCount})`,
    );
  }
  const pid = A.reqPos(pos, `Proposal <proposalId> is required.\n\n${USAGE}`);
  if (sub === "rebase") {
    const res = await client.rebaseProposal(kbId, pid);
    if (b.json) return A.printJson({ kbId, ...res });
    const pr = res.proposal;
    const shortSha = (sha?: string | null) => (sha ? sha.slice(0, 12) : "-");
    return A.outLines(
      res.rebased
        ? `Rebased proposal ${pr.id} (${pr.path})`
        : `Rebase blocked for proposal ${pr.id} (${pr.path})`,
      `  Branch:       ${pr.candidateBranch ?? "-"}`,
      `  Base SHA:     ${shortSha(pr.candidateBaseSha ?? res.headSha)}${pr.rebasedFromSha ? ` (from ${shortSha(pr.rebasedFromSha)})` : ""}`,
      `  Commit SHA:   ${shortSha(pr.candidateCommitSha)}`,
      `  Re-verified:  ${pr.reverifiedAt ?? "pending"} (dependencies: ${res.dependenciesCurrent ? "current" : "stale"})`,
      res.conflictFiles.length > 0 &&
        `  Conflicts:    ${res.conflictFiles.join(", ")}`,
      pr.lintWarnings.length > 0 && `  Lint warns:   ${pr.lintWarnings.length}`,
    );
  }
  const { proposal: pr } =
    sub === "approve"
      ? await client.rpc.kbs.approveProposal({
          params: { kbId, proposalId: pid },
          body: {
            note: s.note?.trim() || undefined,
            ...(b.force ? { force: true } : {}),
          },
        })
      : await client.rpc.kbs.rejectProposal({
          params: { kbId, proposalId: pid },
          body: {
            note: s.note?.trim() || undefined,
          },
        });
  return b.json
    ? A.printJson({ kbId, proposal: pr })
    : A.out(
        sub === "approve"
          ? `Approved proposal ${pr.id} (${pr.path})${pr.appliedCommitSha ? ` [commit: ${pr.appliedCommitSha.slice(0, 12)}]` : ""}`
          : `Rejected proposal ${pr.id} (${pr.path})${pr.reviewNote ? ` — ${pr.reviewNote}` : ""}`,
      );
}
