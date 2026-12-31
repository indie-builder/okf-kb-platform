import * as A from "../args.js";
import { loadConfig, normalizeServerUrl } from "../config.js";
import { runMcpStdioBridge } from "../mcp-bridge.js";
import {
  installMcpConfig,
  isMcpInstallTarget,
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
} from "../mcp-install.js";
const USAGE = `Usage: okfkb mcp <subcommand> [options]
Subcommands:
  install <claude|cursor|codex|antigravity|opencode> [--kb <kbId>] [--workspace <wsId>] [--profile <agent|read|full>] [--dry-run] [--project <path>] [--name <id>] [--server <url>] [--api-key <key>] [--json]
  serve [--kb <kbId>] [--workspace <wsId>] [--profile <agent|read|full>] [--server <url>] [--api-key <key>]`;
export async function mcpCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "mcp", {
    install:
      "kb:s workspace:s:w profile:s dry-run:b project:s:p name:s server:s:s api-key:s:k json:b help:b:h",
    serve: "kb:s workspace:s:w profile:s server:s:s api-key:s:k help:b:h",
  });
  if (!m) return;
  const { sub, s, b, pos } = m;
  const profile = A.parseOptEnum(s.profile, MCP_PROFILES, "--profile");
  const cfg = await loadConfig();
  const env = {
    serverUrl: s.server ? normalizeServerUrl(s.server) : cfg.serverUrl,
    apiKey: s["api-key"]?.trim() || cfg.apiKey,
    kbId: s.kb?.trim() || undefined,
    workspaceId: s.workspace?.trim() || (!s.kb ? cfg.workspaceId : undefined),
    profile,
  };
  if (sub === "serve") return runMcpStdioBridge(env);
  const target = pos[0]?.trim().toLowerCase();
  if (!target || !isMcpInstallTarget(target))
    throw new A.CliError(
      `Target must be one of: ${MCP_INSTALL_TARGETS.join(", ")}.\n\n${USAGE}`,
    );
  const dryRun = Boolean(b["dry-run"]);
  const plan = await installMcpConfig(target, env, {
    dryRun,
    project: s.project,
    serverName: s.name,
    kbId: env.kbId,
    workspaceId: env.workspaceId,
    profile,
  });
  if (b.json) return A.printJson({ dryRun, ...plan });
  const status = dryRun
    ? `[dry-run] Would ${plan.existed ? "update" : "create"} ${plan.displayName} MCP config`
    : plan.changed
      ? `${plan.existed ? "Updated" : "Created"} ${plan.displayName} MCP config`
      : `${plan.displayName} MCP config is already up to date`;
  A.outLines(
    status,
    `  Path:     ${plan.configPath}`,
    `  Endpoint: ${plan.endpointUrl}`,
    plan.workspaceId && "  Workspace: " + plan.workspaceId,
    plan.kbId && `  KB Scope: ${plan.kbId}`,
    plan.profile && `  Profile:  ${plan.profile}`,
    `  Format:   ${plan.format}`,
    "",
    plan.content.trimEnd(),
  );
}
