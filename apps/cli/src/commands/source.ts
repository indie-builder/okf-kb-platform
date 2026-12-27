import {
  CliError,
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
} from "../args.js";
import { OkfKbClient, type ListPaginationParams } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const SOURCE_USAGE = `Usage: okfkb source <subcommand> [options]

Subcommands:
  list [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
      List data sources in a knowledge base
  sync <sourceId> [--kb <kbId>] [--json]
      Re-sync a data source and check for grounding drift issues
  chunks <sourceId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
      Inspect indexed source chunks for a data source
  delete <sourceId> [--kb <kbId>] [--json]
      Delete a data source from a knowledge base`;

export async function sourceCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${SOURCE_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SOURCE_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      pageSize: parsed.strings["page-size"]
        ? parsePositiveInt(parsed.strings["page-size"], "page-size")
        : 100,
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { sources, pagination } = parsed.booleans.all
      ? { sources: await client.listSources(kbId), pagination: undefined }
      : await client.listSourcesPage(kbId, paginationParams);

    if (parsed.booleans.json) {
      printJson({ kbId, sources, ...(pagination ? { pagination } : {}) });
      return;
    }

    if (sources.length === 0) {
      process.stdout.write(`No data sources found in KB ${kbId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = sources.map((src) => [
      src.id,
      src.name,
      src.type,
      src.status,
      src.lastSyncedAt ?? src.updatedAt,
      src.uri ?? "-",
    ]);
    process.stdout.write(
      `${formatTable(["ID", "NAME", "TYPE", "STATUS", "UPDATED", "URI"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "sync") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SOURCE_USAGE}\n`);
      return;
    }

    const sourceId = parsed.positionals[0]?.trim();
    if (!sourceId) {
      throw new CliError(`Source ID is required.\n\n${SOURCE_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.syncSource(kbId, sourceId);

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    process.stdout.write(
      `Synced source ${result.source.name} (${result.source.id}) [status: ${result.source.status}] — ${result.driftIssues.length} drift issue(s)\n`,
    );
    if (result.driftIssues.length > 0) {
      const rows = result.driftIssues.map((issue) => [
        issue.kind,
        issue.page,
        issue.claimId,
        issue.resources.join(", "),
      ]);
      process.stdout.write(
        `\n${formatTable(["KIND", "PAGE", "CLAIM", "RESOURCES"], rows)}\n`,
      );
    }
    return;
  }

  if (sub === "chunks") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SOURCE_USAGE}\n`);
      return;
    }

    const sourceId = parsed.positionals[0]?.trim();
    if (!sourceId) {
      throw new CliError(`Source ID is required.\n\n${SOURCE_USAGE}`);
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      pageSize: parsed.strings["page-size"]
        ? parsePositiveInt(parsed.strings["page-size"], "page-size")
        : 50,
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { source, chunks, pagination } = parsed.booleans.all
      ? {
          ...(await client.listSourceChunks(kbId, sourceId)),
          pagination: undefined,
        }
      : await client.listSourceChunksPage(kbId, sourceId, paginationParams);

    if (parsed.booleans.json) {
      printJson({
        kbId,
        source,
        chunks,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    process.stdout.write(
      `Source ${source.name} (${source.id}, type: ${source.type}, status: ${source.status}) — ${chunks.length} chunk(s)\n`,
    );
    if (chunks.length === 0) {
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    for (const chunk of chunks) {
      const heading = chunk.heading ? ` — ${chunk.heading}` : "";
      const preview = chunk.content.replace(/\s+/gu, " ").trim().slice(0, 200);
      process.stdout.write(
        `\n[#${chunk.chunkIndex}] (${chunk.id})${heading}\n  ${preview}${chunk.content.length > 200 ? "..." : ""}\n`,
      );
    }
    if (pagination) {
      process.stdout.write(`\n${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "delete") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SOURCE_USAGE}\n`);
      return;
    }

    const sourceId = parsed.positionals[0]?.trim();
    if (!sourceId) {
      throw new CliError(`Source ID is required.\n\n${SOURCE_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.deleteSource(kbId, sourceId);

    if (parsed.booleans.json) {
      printJson({ kbId, sourceId, ...result });
      return;
    }

    process.stdout.write(`Deleted source ${sourceId} from KB ${kbId}.\n`);
    return;
  }

  throw new CliError(`Unknown source subcommand: ${sub}\n\n${SOURCE_USAGE}`);
}
