import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  KB_PROPOSAL_STATUSES,
  type KbProposal,
  type KbProposalStatus,
} from "@okf-kb/shared";
import {
  CliError,
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
  readStdinText,
} from "../args.js";
import { OkfKbClient, type ListProposalsParams } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const PROPOSAL_USAGE = `Usage: okfkb proposal <subcommand> [options]

Subcommands:
  create <pagePath> [--file <mdPath> | --stdin] [--summary <text>] [--base-version <hash>] [--kb <kbId>] [--json]
      Submit a page revision proposal for review
  list [--status open|approved|rejected|superseded|all] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--kb <kbId>] [--json]
      List page revision proposals in a knowledge base
  approve <proposalId> [--note <text>] [--force] [--kb <kbId>] [--json]
      Approve and merge an open revision proposal
  reject <proposalId> [--note <text>] [--kb <kbId>] [--json]
      Reject an open revision proposal`;

function parseProposalStatus(raw: string): KbProposalStatus | "all" {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "all") return "all";
  const matched = KB_PROPOSAL_STATUSES.find((status) => status === normalized);
  if (matched) return matched;
  throw new CliError(
    `Invalid --status "${raw}". Expected one of: ${KB_PROPOSAL_STATUSES.join(", ")}, all.`,
  );
}

function formatProposer(proposal: KbProposal): string {
  if (proposal.proposerEmail) return proposal.proposerEmail;
  if (proposal.proposerKeyId) return `key:${proposal.proposerKeyId}`;
  return proposal.proposerKind;
}

function truncateText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return "-";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3)}...`;
}

export async function proposalCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${PROPOSAL_USAGE}\n`);
    return;
  }

  if (sub === "create") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      file: { type: "string", short: "f" },
      stdin: { type: "boolean" },
      summary: { type: "string", short: "s" },
      "base-version": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PROPOSAL_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <pagePath> is required.\n\n${PROPOSAL_USAGE}`);
    }

    const fileFlag = parsed.strings.file?.trim();
    if (fileFlag && parsed.booleans.stdin) {
      throw new CliError("Cannot specify both --file and --stdin.");
    }

    let markdown: string;
    if (fileFlag) {
      markdown = await readFile(path.resolve(fileFlag), "utf8");
    } else if (parsed.booleans.stdin || !process.stdin.isTTY) {
      markdown = await readStdinText();
    } else {
      throw new CliError(
        `Provide page Markdown via --file <mdPath> or --stdin.\n\n${PROPOSAL_USAGE}`,
      );
    }

    if (markdown.trim().length === 0) {
      throw new CliError("Proposal Markdown content cannot be empty.");
    }

    const summary = parsed.strings.summary?.trim();
    const baseVersionHash = parsed.strings["base-version"]?.trim();

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const proposal = await client.createProposal(kbId, {
      path: pagePath,
      markdown,
      ...(summary ? { summary } : {}),
      ...(baseVersionHash ? { baseVersionHash } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, proposal });
      return;
    }

    const warningNote =
      proposal.lintWarnings.length > 0
        ? ` (${proposal.lintWarnings.length} lint warning(s))`
        : "";
    process.stdout.write(
      `Created proposal ${proposal.id} for ${proposal.path} [${proposal.status}]${warningNote}\n`,
    );
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      status: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PROPOSAL_USAGE}\n`);
      return;
    }

    const status = parsed.strings.status
      ? parseProposalStatus(parsed.strings.status)
      : undefined;
    const params: ListProposalsParams = {
      ...(status ? { status } : {}),
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      ...(parsed.strings["page-size"]
        ? {
            pageSize: parsePositiveInt(
              parsed.strings["page-size"],
              "page-size",
            ),
          }
        : {}),
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.listProposals(kbId, params);

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    if (result.items.length === 0) {
      process.stdout.write(
        `No proposals found in KB ${kbId}${status ? ` (status: ${status})` : ""}.\n`,
      );
      process.stdout.write(
        `${formatPaginationFooter(result.pagination)} (open: ${result.openCount})\n`,
      );
      return;
    }

    const rows = result.items.map((item) => [
      item.id,
      item.status,
      item.path,
      formatProposer(item),
      truncateText(item.summary, 48),
      item.updatedAt,
    ]);
    process.stdout.write(
      `${formatTable(["ID", "STATUS", "PATH", "PROPOSER", "SUMMARY", "UPDATED"], rows)}\n`,
    );
    process.stdout.write(
      `${formatPaginationFooter(result.pagination)} (open: ${result.openCount})\n`,
    );
    return;
  }

  if (sub === "approve") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      note: { type: "string", short: "n" },
      force: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PROPOSAL_USAGE}\n`);
      return;
    }

    const proposalId = parsed.positionals[0]?.trim();
    if (!proposalId) {
      throw new CliError(
        `Proposal <proposalId> is required.\n\n${PROPOSAL_USAGE}`,
      );
    }

    const note = parsed.strings.note?.trim();
    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const proposal = await client.approveProposal(kbId, proposalId, {
      ...(note ? { note } : {}),
      ...(parsed.booleans.force ? { force: true } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, proposal });
      return;
    }

    const commitNote = proposal.appliedCommitSha
      ? ` [commit: ${proposal.appliedCommitSha.slice(0, 12)}]`
      : "";
    process.stdout.write(
      `Approved proposal ${proposal.id} (${proposal.path})${commitNote}\n`,
    );
    return;
  }

  if (sub === "reject") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      note: { type: "string", short: "n" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PROPOSAL_USAGE}\n`);
      return;
    }

    const proposalId = parsed.positionals[0]?.trim();
    if (!proposalId) {
      throw new CliError(
        `Proposal <proposalId> is required.\n\n${PROPOSAL_USAGE}`,
      );
    }

    const note = parsed.strings.note?.trim();
    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const proposal = await client.rejectProposal(kbId, proposalId, {
      ...(note ? { note } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, proposal });
      return;
    }

    const noteSuffix = proposal.reviewNote ? ` — ${proposal.reviewNote}` : "";
    process.stdout.write(
      `Rejected proposal ${proposal.id} (${proposal.path})${noteSuffix}\n`,
    );
    return;
  }

  throw new CliError(
    `Unknown proposal subcommand: ${sub}\n\n${PROPOSAL_USAGE}`,
  );
}
