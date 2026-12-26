import { CliError, formatTable, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig, updateConfig } from "../config.js";

const WORKSPACE_USAGE = `Usage: okfkb workspace <subcommand> [options]

Subcommands:
  list                                            List accessible workspaces
  create <name> [--slug <slug>] [--description <desc>] [--use]
                                                  Create a workspace
  use <wsId>                                      Set active workspace in config

Options:
  --json                                          Output raw JSON`;

export async function workspaceCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${WORKSPACE_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }
    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const workspaces = await client.listWorkspaces();

    if (parsed.booleans.json) {
      printJson({ workspaces, activeWorkspaceId: config.workspaceId });
      return;
    }

    if (workspaces.length === 0) {
      process.stdout.write("No workspaces found.\n");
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
