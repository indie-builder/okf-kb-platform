import { readFile } from "node:fs/promises";
import path from "node:path";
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
import { OkfKbClient, type ListPaginationParams } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const PAGE_USAGE = `Usage: okfkb page <subcommand> [options]

Subcommands:
  read <path> [--kb <kbId>] [--provenance] [--json]
      Read full OKF page content
  put <path> [--file <localFile> | --stdin] [--message <msg>] [--author-name <name>] [--author-email <email>] [--kb <kbId>] [--json]
      Create or update an OKF page (auto-repairs frontmatter on server)
  delete <path> [--kb <kbId>] [--json]
      Delete an OKF page
  history [path] [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
      Show Git revision history for a page or entire KB
  diff <path> --from <sha> [--to <sha>] [--kb <kbId>] [--json]
      Show unified diff between two page revisions (default --to HEAD)
  rollback <path> --to <sha> [--message <msg>] [--author-name <name>] [--author-email <email>] [--kb <kbId>] [--json]
      Roll back an OKF page to a prior revision SHA
  move <fromPath> <toPath> [--kb <kbId>] [--no-rewrite-links] [--message <msg>] [--json]
      Move or rename an OKF page and optionally rewrite incoming/relative links`;

export async function pageCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${PAGE_USAGE}\n`);
    return;
  }

  if (sub === "read") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      provenance: { type: "boolean", short: "p" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <path> is required.\n\n${PAGE_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.getPageContent(kbId, pagePath);

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    const markdown = result.page.markdown.endsWith("\n")
      ? result.page.markdown
      : `${result.page.markdown}\n`;
    process.stdout.write(markdown);

    if (parsed.booleans.provenance) {
      process.stdout.write("\n--- Provenance ---\n");
      if (result.page.sources.length > 0) {
        process.stdout.write("Sources:\n");
        for (const source of result.page.sources) {
          process.stdout.write(
            `  - ${source.resource}${source.label ? ` (${source.label})` : ""}\n`,
          );
        }
      } else {
        process.stdout.write("Sources: (none)\n");
      }

      if (result.claims.length > 0) {
        process.stdout.write("Claims:\n");
        for (const claim of result.claims) {
          process.stdout.write(
            `  - [${claim.id}] ${claim.statement ?? "(statement omitted)"}${claim.status ? ` (${claim.status})` : ""}\n`,
          );
          for (const evidence of claim.evidence ?? []) {
            process.stdout.write(
              `      evidence: ${evidence.resource}${evidence.version ? ` @ ${evidence.version}` : ""}\n`,
            );
          }
        }
      } else {
        process.stdout.write("Claims: (none)\n");
      }
    }
    return;
  }

  if (sub === "put") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      file: { type: "string", short: "f" },
      stdin: { type: "boolean" },
      message: { type: "string", short: "m" },
      "author-name": { type: "string" },
      "author-email": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <path> is required.\n\n${PAGE_USAGE}`);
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
        `Provide page Markdown via --file <localFile> or --stdin.\n\n${PAGE_USAGE}`,
      );
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.upsertPageContent(kbId, {
      path: pagePath,
      markdown,
      ...(parsed.strings.message?.trim()
        ? { commitMessage: parsed.strings.message.trim() }
        : {}),
      ...(parsed.strings["author-name"]?.trim()
        ? { authorName: parsed.strings["author-name"].trim() }
        : {}),
      ...(parsed.strings["author-email"]?.trim()
        ? { authorEmail: parsed.strings["author-email"].trim() }
        : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    process.stdout.write(
      `Saved page ${result.page.path} (${result.page.title}) [version: ${result.page.versionHash.slice(0, 12)}]${result.repaired ? " [frontmatter repaired]" : ""}\n`,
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
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <path> is required.\n\n${PAGE_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.deletePageContent(kbId, pagePath);

    if (parsed.booleans.json) {
      printJson({ kbId, path: pagePath, ...result });
      return;
    }

    process.stdout.write(`Deleted page ${pagePath} from KB ${kbId}.\n`);
    return;
  }

  if (sub === "history") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim() || undefined;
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
    const { revisions, pagination } = await client.getPageHistoryPage(
      kbId,
      pagePath,
      paginationParams,
    );

    if (parsed.booleans.json) {
      printJson({
        kbId,
        ...(pagePath ? { path: pagePath } : {}),
        revisions,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (revisions.length === 0) {
      process.stdout.write(
        `No revision history found${pagePath ? ` for ${pagePath}` : ""} in KB ${kbId}.\n`,
      );
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = revisions.map((rev) => [
      rev.sha,
      rev.committedAt,
      rev.authorName,
      rev.message,
    ]);
    process.stdout.write(
      `${formatTable(["SHA", "COMMITTED AT", "AUTHOR", "MESSAGE"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "diff") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <path> is required.\n\n${PAGE_USAGE}`);
    }
    const fromSha = parsed.strings.from?.trim();
    if (!fromSha) {
      throw new CliError(`Option --from <sha> is required.\n\n${PAGE_USAGE}`);
    }
    const toSha = parsed.strings.to?.trim() || "HEAD";

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const diff = await client.getPageDiff(kbId, pagePath, fromSha, toSha);

    if (parsed.booleans.json) {
      printJson({ kbId, diff });
      return;
    }

    process.stdout.write(
      `Diff ${diff.pagePath} (${diff.fromSha}..${diff.toSha}) +${diff.additions} -${diff.deletions}\n`,
    );
    if (diff.unifiedDiff) {
      const body = diff.unifiedDiff.endsWith("\n")
        ? diff.unifiedDiff
        : `${diff.unifiedDiff}\n`;
      process.stdout.write(body);
    }
    return;
  }

  if (sub === "rollback") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      to: { type: "string" },
      message: { type: "string", short: "m" },
      "author-name": { type: "string" },
      "author-email": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const pagePath = parsed.positionals[0]?.trim();
    if (!pagePath) {
      throw new CliError(`Page <path> is required.\n\n${PAGE_USAGE}`);
    }
    const targetSha = parsed.strings.to?.trim();
    if (!targetSha) {
      throw new CliError(`Option --to <sha> is required.\n\n${PAGE_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const page = await client.rollbackPage(kbId, {
      path: pagePath,
      revisionSha: targetSha,
      ...(parsed.strings.message?.trim()
        ? { message: parsed.strings.message.trim() }
        : {}),
      ...(parsed.strings["author-name"]?.trim()
        ? { authorName: parsed.strings["author-name"].trim() }
        : {}),
      ...(parsed.strings["author-email"]?.trim()
        ? { authorEmail: parsed.strings["author-email"].trim() }
        : {}),
    });

    if (parsed.booleans.json) {
      printJson({ kbId, page });
      return;
    }

    process.stdout.write(
      `Rolled back page ${page.path} to ${targetSha} [version: ${page.versionHash.slice(0, 12)}]\n`,
    );
    return;
  }

  if (sub === "move") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      "no-rewrite-links": { type: "boolean" },
      message: { type: "string", short: "m" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${PAGE_USAGE}\n`);
      return;
    }

    const fromPath = parsed.positionals[0]?.trim();
    const toPath = parsed.positionals[1]?.trim();
    if (!fromPath || !toPath) {
      throw new CliError(
        `Both <fromPath> and <toPath> are required.\n\n${PAGE_USAGE}`,
      );
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.movePage(kbId, {
      fromPath,
      toPath,
      ...(parsed.booleans["no-rewrite-links"] ? { rewriteLinks: false } : {}),
      ...(parsed.strings.message?.trim()
        ? { commitMessage: parsed.strings.message.trim() }
        : {}),
    });

    if (parsed.booleans.json) {
      printJson(result);
      return;
    }

    process.stdout.write(
      `Moved page ${result.fromPath} -> ${result.toPath} in KB ${result.kbId}\n` +
        `  Rewritten pages (${result.rewrittenPages.length}): ${
          result.rewrittenPages.length > 0
            ? result.rewrittenPages.join(", ")
            : "(none)"
        }\n` +
        `  Commit SHA: ${result.commitSha ?? "(none)"}\n`,
    );
    return;
  }

  throw new CliError(`Unknown page subcommand: ${sub}\n\n${PAGE_USAGE}`);
}
