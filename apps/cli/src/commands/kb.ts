import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  KnowledgeBaseModeSchema,
  type OkfLintWarningDto,
} from "@okf-kb/shared";
import { z } from "zod";
import {
  CliError,
  formatPaginationFooter,
  formatTable,
  maskSecret,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
} from "../args.js";
import {
  OkfKbClient,
  type ImportOkfFile,
  type ListPaginationParams,
} from "../client.js";
import {
  loadConfig,
  readStoredConfig,
  resolveKbId,
  updateConfig,
} from "../config.js";

const IMPORT_BUNDLE_SCHEMA = z.looseObject({
  files: z.array(
    z.object({
      path: z.string().min(1),
      content: z.string(),
    }),
  ),
});

const IMPORT_EXCLUDED_DIRS = new Set([".git", "node_modules"]);
const IMPORT_EXCLUDED_FILES = new Set(["index.md", "log.md"]);

async function collectMarkdownFilesFromDir(
  rootDir: string,
  currentDir: string,
  out: ImportOkfFile[],
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (IMPORT_EXCLUDED_DIRS.has(entry.name)) continue;
      await collectMarkdownFilesFromDir(rootDir, fullPath, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith(".md") || IMPORT_EXCLUDED_FILES.has(lower)) continue;
    const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/");
    const content = await readFile(fullPath, "utf8");
    out.push({ path: relPath, content });
  }
}

const KB_USAGE = `Usage: okfkb kb <subcommand> [options]

Subcommands:
  list [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all]
                                                  List knowledge bases
  create <name> [--mode docs|code|hybrid] [--description <desc>] [--language <lang>] [--slug <slug>] [--workspace <wsId>] [--use]
                                                  Create a knowledge base
  update [kbId] [--kb <kbId>] [--name <name>] [--description <desc>] [--mode docs|code|hybrid] [--language <lang>]
                                                  Update a knowledge base
  delete [kbId] [--kb <kbId>]                     Delete a knowledge base
  use <kbId> [--workspace <wsId>]                 Set default knowledge base
  pages [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all]
                                                  List OKF pages in a KB
  claims [--kb <kbId>]                            Inspect grounded claims & drift issues
  graph [--kb <kbId>]                             Show knowledge graph summary
  lint [kbId] [--kb <kbId>]                       Run OKF linter and inspect warnings & wanted pages
  reindex [kbId] [--kb <kbId>]                    Rebuild search index & vector embeddings
  import <bundleJsonOrDir> [--kb <kbId>] [--mode merge|replace] [--message <msg>] [--json]
                                                  Import an OKF .json backup bundle or local Markdown directory

Options:
  --page <n>                                      Page number (1-based)
  --page-size <n>                                 Items per page (default: 100)
  --sort-order asc|desc                           Sort direction
  --all                                           Fetch all pages automatically
  --json                                          Output raw JSON`;

export async function kbCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${KB_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      workspace: { type: "string", short: "w" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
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
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const { kbs, pagination } = parsed.booleans.all
      ? { kbs: await client.listKbs(workspaceId), pagination: undefined }
      : await client.listKbsPage(workspaceId, paginationParams);

    if (parsed.booleans.json) {
      printJson({
        workspaceId,
        kbs,
        defaultKbId: config.defaultKbId ?? null,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (kbs.length === 0) {
      process.stdout.write(`No knowledge bases in workspace ${workspaceId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = kbs.map((kb) => [
      kb.id === config.defaultKbId ? "*" : "",
      kb.id,
      kb.name,
      kb.mode,
      kb.language,
      String(kb.pageCount ?? 0),
      kb.description ?? "",
    ]);
    process.stdout.write(
      `${formatTable(["", "ID", "NAME", "MODE", "LANG", "PAGES", "DESCRIPTION"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "create") {
    const parsed = parseCliArgs(argv.slice(1), {
      mode: { type: "string", short: "m" },
      description: { type: "string", short: "d" },
      language: { type: "string", short: "l" },
      slug: { type: "string" },
      workspace: { type: "string", short: "w" },
      use: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const name = parsed.positionals.join(" ").trim();
    if (!name) {
      throw new CliError("Knowledge base name is required.\n\n" + KB_USAGE);
    }

    const modeRaw = parsed.strings.mode;
    const modeParsed = modeRaw
      ? KnowledgeBaseModeSchema.safeParse(modeRaw)
      : undefined;
    if (modeParsed && !modeParsed.success) {
      throw new CliError(
        `Invalid --mode "${modeRaw}". Expected one of: docs, code, hybrid.`,
      );
    }

    const config = await loadConfig();
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const kb = await client.createKb(workspaceId, {
      name,
      ...(modeParsed?.success ? { mode: modeParsed.data } : {}),
      ...(parsed.strings.description
        ? { description: parsed.strings.description }
        : {}),
      ...(parsed.strings.language ? { language: parsed.strings.language } : {}),
      ...(parsed.strings.slug ? { slug: parsed.strings.slug } : {}),
    });

    if (parsed.booleans.use) {
      await updateConfig({ workspaceId, defaultKbId: kb.id });
    }

    if (parsed.booleans.json) {
      printJson({ kb, active: Boolean(parsed.booleans.use) });
      return;
    }

    process.stdout.write(
      `Created KB ${kb.name} (${kb.id}, mode: ${kb.mode}, workspace: ${kb.workspaceId})${parsed.booleans.use ? " [default]" : ""}\n`,
    );
    return;
  }

  if (sub === "update") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      name: { type: "string", short: "n" },
      description: { type: "string", short: "d" },
      mode: { type: "string", short: "m" },
      language: { type: "string", short: "l" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const modeRaw = parsed.strings.mode;
    const modeParsed = modeRaw
      ? KnowledgeBaseModeSchema.safeParse(modeRaw)
      : undefined;
    if (modeParsed && !modeParsed.success) {
      throw new CliError(
        `Invalid --mode "${modeRaw}". Expected one of: docs, code, hybrid.`,
      );
    }

    const patch = {
      ...(parsed.strings.name?.trim()
        ? { name: parsed.strings.name.trim() }
        : {}),
      ...(parsed.strings.description !== undefined
        ? { description: parsed.strings.description }
        : {}),
      ...(modeParsed?.success ? { mode: modeParsed.data } : {}),
      ...(parsed.strings.language?.trim()
        ? { language: parsed.strings.language.trim() }
        : {}),
    };

    if (Object.keys(patch).length === 0) {
      throw new CliError(
        "Provide at least one option to update (--name, --description, --mode, or --language).",
      );
    }

    const config = await loadConfig();
    const kbId = resolveKbId(
      parsed.positionals[0] ?? parsed.strings.kb,
      config,
    );
    const client = new OkfKbClient(config);
    const kb = await client.updateKb(kbId, patch);

    if (parsed.booleans.json) {
      printJson({ kb });
      return;
    }

    process.stdout.write(
      `Updated KB ${kb.name} (${kb.id}, mode: ${kb.mode}, lang: ${kb.language})\n`,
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
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const kbId = resolveKbId(
      parsed.positionals[0] ?? parsed.strings.kb,
      config,
    );
    const client = new OkfKbClient(config);
    const result = await client.deleteKb(kbId);

    const stored = await readStoredConfig();
    if (stored && stored.defaultKbId === kbId) {
      await updateConfig({ defaultKbId: null });
    }

    if (parsed.booleans.json) {
      printJson({ kbId, ...result });
      return;
    }

    process.stdout.write(`Deleted KB ${kbId}.\n`);
    return;
  }

  if (sub === "use") {
    const parsed = parseCliArgs(argv.slice(1), {
      workspace: { type: "string", short: "w" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const target = parsed.positionals[0]?.trim();
    if (!target) {
      throw new CliError("Knowledge base ID is required.\n\n" + KB_USAGE);
    }

    const config = await loadConfig();
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const kbs = await client.listKbs(workspaceId);
    const match = kbs.find((kb) => kb.id === target || kb.slug === target);
    if (!match) {
      const available = kbs.map((kb) => `${kb.id} (${kb.slug})`).join(", ");
      throw new CliError(
        `Knowledge base "${target}" not found in workspace ${workspaceId}.${available ? ` Available: ${available}` : ""}`,
      );
    }

    const updated = await updateConfig({
      workspaceId,
      defaultKbId: match.id,
    });

    if (parsed.booleans.json) {
      printJson({
        kb: match,
        config: {
          ...updated.config,
          apiKey: maskSecret(updated.config.apiKey),
        },
      });
      return;
    }

    process.stdout.write(
      `Default KB set to ${match.name} (${match.id}) in workspace ${workspaceId}\n`,
    );
    return;
  }

  if (sub === "pages") {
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
      process.stdout.write(`${KB_USAGE}\n`);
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
    const { pages, pagination } = parsed.booleans.all
      ? { pages: await client.listPages(kbId), pagination: undefined }
      : await client.listPagesPage(kbId, paginationParams);

    if (parsed.booleans.json) {
      printJson({
        kbId,
        pages,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }
    if (pages.length === 0) {
      process.stdout.write(`No OKF pages in KB ${kbId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }
    const rows = pages.map((page) => [
      page.path,
      page.type,
      page.status ?? "stable",
      String(page.sources.length),
      page.title,
    ]);
    process.stdout.write(
      `${formatTable(["PATH", "TYPE", "STATUS", "SOURCES", "TITLE"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "claims") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }
    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const claims = await client.getClaims(kbId);

    if (parsed.booleans.json) {
      printJson({ kbId, ...claims });
      return;
    }

    const pageEntries = Object.entries(claims.pages);
    const totalClaims = pageEntries.reduce(
      (sum, [, doc]) => sum + doc.claims.length,
      0,
    );
    process.stdout.write(
      `KB ${kbId}: ${totalClaims} claims across ${pageEntries.length} pages, ${claims.issues.length} drift issue(s).\n`,
    );
    if (claims.issues.length > 0) {
      const rows = claims.issues.map((issue) => [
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

  if (sub === "graph") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }
    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const graph = await client.getGraph(kbId);

    if (parsed.booleans.json) {
      printJson(graph);
      return;
    }

    process.stdout.write(
      `Knowledge Graph for ${kbId}: ${graph.nodes.length} nodes, ${graph.edges.length} edges, types: ${graph.types.join(", ") || "(none)"}\n`,
    );
    if (graph.nodes.length > 0) {
      const rows = graph.nodes.map((node) => [
        node.path,
        node.type,
        node.title,
      ]);
      process.stdout.write(
        `\n${formatTable(["PATH", "TYPE", "TITLE"], rows)}\n`,
      );
    }
    return;
  }

  if (sub === "lint") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const kbId = resolveKbId(
      parsed.positionals[0] ?? parsed.strings.kb,
      config,
    );
    const client = new OkfKbClient(config);
    const report = await client.lintKb(kbId);

    if (parsed.booleans.json) {
      printJson({ kbId, ...report });
      return;
    }

    process.stdout.write(
      `Lint report for KB ${kbId}: ${report.pageCount} page(s), ${report.warnings.length} warning(s), ${report.wantedPages.length} wanted page(s).\n`,
    );

    if (report.warnings.length === 0 && report.wantedPages.length === 0) {
      process.stdout.write("All OKF lint checks passed with no warnings.\n");
      return;
    }

    const orderedCodes = [
      "dlp_leak",
      "stale_verification",
      "invalid_mermaid",
      "broken_link",
      "orphan_page",
      "expired_stale_after",
      "table_escaped_pipe",
    ] as const;

    const grouped = new Map<string, OkfLintWarningDto[]>();
    for (const warning of report.warnings) {
      const list = grouped.get(warning.code) ?? [];
      list.push(warning);
      grouped.set(warning.code, list);
    }

    const allCodes = [
      ...orderedCodes,
      ...[...grouped.keys()].filter(
        (code) => !(orderedCodes as readonly string[]).includes(code),
      ),
    ];

    for (const code of allCodes) {
      const items = grouped.get(code);
      if (!items || items.length === 0) continue;
      process.stdout.write(`\n[${code}] (${items.length}):\n`);
      const rows = items.map((warning) => [
        warning.page,
        warning.target ?? warning.staleAfter ?? "-",
        warning.message,
      ]);
      process.stdout.write(
        `${formatTable(["PAGE", "TARGET", "MESSAGE"], rows)}\n`,
      );
    }

    if (report.wantedPages.length > 0) {
      const topWanted = [...report.wantedPages]
        .sort((left, right) => right.count - left.count)
        .slice(0, 20);
      process.stdout.write(`\nTop Wanted Pages (${topWanted.length}):\n`);
      const rows = topWanted.map((wanted) => [
        wanted.target,
        String(wanted.count),
        wanted.referencedBy.join(", "),
      ]);
      process.stdout.write(
        `${formatTable(["TARGET", "REFS", "REFERENCED BY"], rows)}\n`,
      );
    }
    return;
  }

  if (sub === "reindex") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const kbId = resolveKbId(
      parsed.positionals[0] ?? parsed.strings.kb,
      config,
    );
    const client = new OkfKbClient(config);
    const result = await client.reindexKb(kbId);

    if (parsed.booleans.json) {
      printJson(result);
      return;
    }

    const hybridStatus = result.hybridEnabled
      ? result.embeddingModel
        ? `enabled (${result.embeddingModel})`
        : "enabled"
      : "disabled";
    const rerankStatus = result.rerankEnabled ? "enabled" : "disabled";
    process.stdout.write(
      `Reindexed KB ${result.kbId}: ${result.pageCount} page(s), ${result.sectionCount} section(s), ${result.sourceChunkCount} source chunk(s), ${result.embeddingCount} embedding(s)\n` +
        `Hybrid search: ${hybridStatus} | Rerank: ${rerankStatus}\n`,
    );
    return;
  }

  if (sub === "import") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      mode: { type: "string", short: "m" },
      message: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${KB_USAGE}\n`);
      return;
    }

    const inputTarget = parsed.positionals[0]?.trim();
    if (!inputTarget) {
      throw new CliError(`Missing <bundleJsonOrDir> argument.\n\n${KB_USAGE}`);
    }

    const modeRaw = parsed.strings.mode?.trim().toLowerCase();
    if (modeRaw && modeRaw !== "merge" && modeRaw !== "replace") {
      throw new CliError(
        `Invalid --mode "${parsed.strings.mode}". Expected "merge" or "replace".`,
      );
    }
    const mode: "merge" | "replace" | undefined =
      modeRaw === "merge" || modeRaw === "replace" ? modeRaw : undefined;

    const resolvedTarget = path.resolve(inputTarget);
    let targetStat: Awaited<ReturnType<typeof stat>>;
    try {
      targetStat = await stat(resolvedTarget);
    } catch {
      throw new CliError(`Path not found: ${resolvedTarget}`);
    }

    let files: ImportOkfFile[] = [];
    if (targetStat.isDirectory()) {
      await collectMarkdownFilesFromDir(resolvedTarget, resolvedTarget, files);
    } else if (targetStat.isFile()) {
      const rawText = await readFile(resolvedTarget, "utf8");
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (err) {
        throw new CliError(
          `Failed to parse JSON bundle "${resolvedTarget}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const validated = IMPORT_BUNDLE_SCHEMA.safeParse(parsedJson);
      if (!validated.success) {
        throw new CliError(
          `Invalid OKF bundle JSON "${resolvedTarget}": expected { files: [{ path, content }] }.`,
        );
      }
      files = validated.data.files.map((entry) => ({
        path: entry.path.replace(/\\/gu, "/").replace(/^\/+/u, ""),
        content: entry.content,
      }));
    } else {
      throw new CliError(
        `Target must be a JSON bundle file or directory: ${resolvedTarget}`,
      );
    }

    if (files.length === 0) {
      throw new CliError(
        `No importable Markdown files found in "${resolvedTarget}".`,
      );
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.importOkfBundle(kbId, {
      files,
      ...(mode ? { mode } : {}),
      ...(parsed.strings.message?.trim()
        ? { commitMessage: parsed.strings.message.trim() }
        : {}),
    });

    if (parsed.booleans.json) {
      printJson(result);
      return;
    }

    process.stdout.write(
      `Imported OKF bundle into KB ${result.kbId} (mode: ${result.mode})\n` +
        `  Imported files: ${result.importedFiles}\n` +
        `  Removed files:  ${result.removedFiles}\n` +
        `  Pages indexed:  ${result.pageCount} (${result.sectionCount} sections)\n` +
        `  Commit SHA:     ${result.commitSha ?? "(no changes)"}\n`,
    );
    return;
  }

  throw new CliError(`Unknown kb subcommand: ${sub}\n\n${KB_USAGE}`);
}
