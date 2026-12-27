import { CliError, parseCliArgs, printJson } from "../args.js";
import { loadConfig, normalizeServerUrl } from "../config.js";
import { runMcpStdioBridge } from "../mcp-bridge.js";
import {
  installMcpConfig,
  isMcpInstallTarget,
  isMcpProfile,
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
  type McpProfile,
} from "../mcp-install.js";

const MCP_USAGE = `Usage: okfkb mcp <subcommand> [options]

Subcommands:
  install <claude|cursor|codex|antigravity|opencode> [--kb <kbId>] [--profile <agent|read|full>] [--dry-run] [--project <path>] [--name <id>] [--server <url>] [--api-key <key>] [--json]
      Generates or merges remote Streamable HTTP MCP config for the target client.
  serve [--kb <kbId>] [--profile <agent|read|full>] [--server <url>] [--api-key <key>]
      Starts a local stdio-to-Remote-HTTP MCP bridge forwarding to <serverUrl>/mcp.`;

function parseOptionalProfile(raw?: string): McpProfile | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!isMcpProfile(normalized)) {
    throw new CliError(
      `Invalid --profile "${raw}". Allowed profiles: ${MCP_PROFILES.join(", ")}.`,
    );
  }
  return normalized;
}

export async function mcpCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${MCP_USAGE}\n`);
    return;
  }

  if (sub === "install") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      profile: { type: "string" },
      "dry-run": { type: "boolean" },
      project: { type: "string", short: "p" },
      name: { type: "string" },
      server: { type: "string", short: "s" },
      "api-key": { type: "string", short: "k" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });

    if (parsed.booleans.help) {
      process.stdout.write(`${MCP_USAGE}\n`);
      return;
    }

    const rawTarget = parsed.positionals[0]?.trim().toLowerCase();
    if (!rawTarget || !isMcpInstallTarget(rawTarget)) {
      throw new CliError(
        `Target must be one of: ${MCP_INSTALL_TARGETS.join(", ")}.\n\n${MCP_USAGE}`,
      );
    }

    const profile = parseOptionalProfile(parsed.strings.profile);
    const config = await loadConfig();
    const serverUrl = parsed.strings.server
      ? normalizeServerUrl(parsed.strings.server)
      : config.serverUrl;
    const apiKey = parsed.strings["api-key"]?.trim() || config.apiKey;
    const kbId = parsed.strings.kb?.trim() || undefined;
    const dryRun = Boolean(parsed.booleans["dry-run"]);

    const plan = await installMcpConfig(
      rawTarget,
      { serverUrl, apiKey },
      {
        dryRun,
        ...(parsed.strings.project ? { project: parsed.strings.project } : {}),
        ...(parsed.strings.name ? { serverName: parsed.strings.name } : {}),
        ...(kbId ? { kbId } : {}),
        ...(profile ? { profile } : {}),
      },
    );

    if (parsed.booleans.json) {
      printJson({
        dryRun,
        written: plan.written,
        target: plan.target,
        displayName: plan.displayName,
        format: plan.format,
        configPath: plan.configPath,
        endpointUrl: plan.endpointUrl,
        serverName: plan.serverName,
        ...(plan.kbId ? { kbId: plan.kbId } : {}),
        ...(plan.profile ? { profile: plan.profile } : {}),
        existed: plan.existed,
        changed: plan.changed,
        content: plan.content,
      });
      return;
    }

    const statusLine = dryRun
      ? `[dry-run] Would ${plan.existed ? "update" : "create"} ${plan.displayName} MCP config`
      : plan.changed
        ? `${plan.existed ? "Updated" : "Created"} ${plan.displayName} MCP config`
        : `${plan.displayName} MCP config is already up to date`;

    process.stdout.write(
      [
        statusLine,
        `  Path:     ${plan.configPath}`,
        `  Endpoint: ${plan.endpointUrl}`,
        ...(plan.kbId ? [`  KB Scope: ${plan.kbId}`] : []),
        ...(plan.profile ? [`  Profile:  ${plan.profile}`] : []),
        `  Format:   ${plan.format}`,
        "",
        plan.content.trimEnd(),
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "serve") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      profile: { type: "string" },
      server: { type: "string", short: "s" },
      "api-key": { type: "string", short: "k" },
      help: { type: "boolean", short: "h" },
    });

    if (parsed.booleans.help) {
      process.stdout.write(`${MCP_USAGE}\n`);
      return;
    }

    const profile = parseOptionalProfile(parsed.strings.profile);
    const config = await loadConfig();
    const serverUrl = parsed.strings.server
      ? normalizeServerUrl(parsed.strings.server)
      : config.serverUrl;
    const apiKey = parsed.strings["api-key"]?.trim() || config.apiKey;
    const kbId = parsed.strings.kb?.trim() || undefined;

    await runMcpStdioBridge({
      serverUrl,
      apiKey,
      ...(kbId ? { kbId } : {}),
      ...(profile ? { profile } : {}),
    });
    return;
  }

  throw new CliError(`Unknown mcp subcommand: ${sub}\n\n${MCP_USAGE}`);
}
