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
import { loadConfig, updateConfig } from "../config.js";

const WORKSPACE_USAGE = `Usage: okfkb workspace <subcommand> [options]

Subcommands:
  list [--page <n>] [--page-size <n>] [--sort-order asc|desc]
                                                  List accessible workspaces
  create <name> [--slug <slug>] [--description <desc>] [--use]
                                                  Create a workspace
  use <wsId>                                      Set active workspace in config

Options:
  --page <n>                                      Page number (1-based)
  --page-size <n>                                 Items per page
  --sort-order asc|desc                           Sort direction
  --json                                          Output raw JSON`;

export async function workspaceCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${WORKSPACE_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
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
    const client = new OkfKbClient(config);
    const { workspaces, pagination } =
      await client.listWorkspacesPage(paginationParams);

    if (parsed.booleans.json) {
      printJson({
        workspaces,
        activeWorkspaceId: config.workspaceId,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (workspaces.length === 0) {
      process.stdout.write("No workspaces found.\n");
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = workspaces.map((ws) => [
      ws.id === config.workspaceId ? "*" : "",
      ws.id,
      ws.slug,
      ws.name,
      ws.description ?? "",
    ]);
    process.stdout.write(
      `${formatTable(["", "ID", "SLUG", "NAME", "DESCRIPTION"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "create") {
    const parsed = parseCliArgs(argv.slice(1), {
      slug: { type: "string" },
      description: { type: "string", short: "d" },
      use: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }
    const name = parsed.positionals.join(" ").trim();
    if (!name) {
      throw new CliError("Workspace name is required.\n\n" + WORKSPACE_USAGE);
    }

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const workspace = await client.createWorkspace({
      name,
      ...(parsed.strings.slug ? { slug: parsed.strings.slug } : {}),
      ...(parsed.strings.description
        ? { description: parsed.strings.description }
        : {}),
    });

    if (parsed.booleans.use) {
      await updateConfig({ workspaceId: workspace.id, defaultKbId: null });
    }

    if (parsed.booleans.json) {
      printJson({ workspace, active: Boolean(parsed.booleans.use) });
      return;
    }

    process.stdout.write(
      `Created workspace ${workspace.name} (${workspace.id}, slug: ${workspace.slug})${parsed.booleans.use ? " [active]" : ""}\n`,
    );
    return;
  }

  if (sub === "use") {
    const parsed = parseCliArgs(argv.slice(1), {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }
    const target = parsed.positionals[0]?.trim();
    if (!target) {
      throw new CliError("Workspace ID is required.\n\n" + WORKSPACE_USAGE);
    }

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const workspaces = await client.listWorkspaces();
    const match = workspaces.find(
      (ws) => ws.id === target || ws.slug === target,
    );
    if (!match) {
      const available = workspaces
        .map((ws) => `${ws.id} (${ws.slug})`)
        .join(", ");
      throw new CliError(
        `Workspace "${target}" not found.${available ? ` Available: ${available}` : ""}`,
      );
    }

    const switched = match.id !== config.workspaceId;
    const updated = await updateConfig({
      workspaceId: match.id,
      ...(switched ? { defaultKbId: null } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ workspace: match, config: updated.config });
      return;
    }

    process.stdout.write(
      `Active workspace set to ${match.name} (${match.id})\n`,
    );
    return;
  }

  throw new CliError(
    `Unknown workspace subcommand: ${sub}\n\n${WORKSPACE_USAGE}`,
  );
}
