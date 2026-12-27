import {
  CliError,
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient, type ListFaqsParams } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const FAQ_USAGE = `Usage: okfkb faq <subcommand> [options]

Subcommands:
  list [--kb <kbId>] [--q <query>] [--page <n>] [--page-size <n>] [--json]
      List FAQ entries in a knowledge base
  add --question <q> --answer <a> [--similar <q2>]... [--source-page <path>] [--tags <csv>] [--kb <kbId>] [--json]
      Add a standard Q&A (FAQ) entry to a knowledge base
  delete <faqId> [--kb <kbId>] [--json]
      Delete an FAQ entry from a knowledge base`;

function truncateText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return "-";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3)}...`;
}

export async function faqCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${FAQ_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      q: { type: "string", short: "q" },
      page: { type: "string" },
      "page-size": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${FAQ_USAGE}\n`);
      return;
    }

    const q = parsed.strings.q?.trim();
    const params: ListFaqsParams = {
      ...(q ? { q } : {}),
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
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.listFaqs(kbId, params);

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    if (result.items.length === 0) {
      process.stdout.write(
        `No FAQs found in KB ${kbId}${q ? ` matching "${q}"` : ""}.\n`,
      );
      process.stdout.write(`${formatPaginationFooter(result.pagination)}\n`);
      return;
    }

    const rows = result.items.map((item) => [
      item.id,
      item.enabled ? "enabled" : "disabled",
      String(item.hitCount),
      String(item.similarQuestions.length),
      truncateText(item.question, 48),
      item.tags.length > 0 ? item.tags.join(",") : "-",
      item.sourcePage?.trim() || "-",
    ]);
    process.stdout.write(
      `${formatTable(["ID", "STATUS", "HITS", "SIMILAR", "QUESTION", "TAGS", "SOURCE PAGE"], rows)}\n`,
    );
    process.stdout.write(`${formatPaginationFooter(result.pagination)}\n`);
    return;
  }

  if (sub === "add") {
    const parsed = parseCliArgs(argv.slice(1), {
      question: { type: "string" },
      answer: { type: "string" },
      similar: { type: "string", multiple: true },
      "source-page": { type: "string" },
      tags: { type: "string", multiple: true },
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${FAQ_USAGE}\n`);
      return;
    }

    const question = parsed.strings.question?.trim();
    const answer = parsed.strings.answer?.trim();
    if (!question || !answer) {
      throw new CliError(
        `Options --question and --answer are both required.\n\n${FAQ_USAGE}`,
      );
    }

    const similarQuestions = [
      ...new Set(
        (parsed.multiStrings.similar ?? [])
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0),
      ),
    ];
    const tags = [
      ...new Set(
        (parsed.multiStrings.tags ?? [])
          .flatMap((entry) => entry.split(","))
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0),
      ),
    ];
    const sourcePage = parsed.strings["source-page"]?.trim() || undefined;

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const faq = await client.createFaq(kbId, {
      question,
      answer,
      ...(similarQuestions.length > 0 ? { similarQuestions } : {}),
      ...(sourcePage ? { sourcePage } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, faq });
      return;
    }

    process.stdout.write(
      [
        `Created FAQ ${faq.id} in KB ${kbId}`,
        `  Question:    ${faq.question}`,
        `  Similar:     ${faq.similarQuestions.length > 0 ? faq.similarQuestions.join(" | ") : "-"}`,
        `  Tags:        ${faq.tags.length > 0 ? faq.tags.join(", ") : "-"}`,
        `  Source Page: ${faq.sourcePage ?? "-"}`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "delete") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${FAQ_USAGE}\n`);
      return;
    }

    const faqId = parsed.positionals[0]?.trim();
    if (!faqId) {
      throw new CliError(`FAQ <faqId> is required.\n\n${FAQ_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.deleteFaq(kbId, faqId);

    if (parsed.booleans.json) {
      printJson({ kbId, faqId, ...result });
      return;
    }

    process.stdout.write(`Deleted FAQ ${faqId} from KB ${kbId}.\n`);
    return;
  }

  throw new CliError(`Unknown faq subcommand: ${sub}\n\n${FAQ_USAGE}`);
}
