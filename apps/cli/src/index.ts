#!/usr/bin/env node
import { CliError, extractGlobalOptions } from "./args.js";
import { setDefaultRequestTimeoutMs } from "./client.js";
import { askCommand } from "./commands/ask.js";
import { auditCommand } from "./commands/audit.js";
import { loginCommand, statusCommand } from "./commands/auth.js";
import { compileCommand } from "./commands/compile.js";
import { doctorCommand } from "./commands/doctor.js";
import { kbCommand } from "./commands/kb.js";
import { mcpCommand } from "./commands/mcp.js";
import { pullCommand } from "./commands/pull.js";
import { pushCommand } from "./commands/push.js";
import { readCommand } from "./commands/read.js";
import { searchCommand } from "./commands/search.js";
import { syncCommand } from "./commands/sync.js";
import { workspaceCommand } from "./commands/workspace.js";

const CLI_VERSION = "0.1.0";

const ROOT_HELP = `okfkb v${CLI_VERSION} — CLI client for the OKF-KB Online Platform

Usage:
  okfkb [--timeout <ms>] <command> [subcommand] [options]

Commands:
  login      --server <url> --api-key <key> [--workspace <wsId>]
             Verify /health and save config to ~/.okfkb/config.json
  status     Show config, live server health, and active workspace/KB
  doctor     [--json]
             Check config, /health/ready (DB/Redis/Docreader), API auth, and /mcp reachability
  audit      [--workspace <wsId>] [--limit <n>] [--json]
             Display workspace governance audit logs
  workspace  list | create <name> | use <wsId>
  kb         list | create <name> [--mode docs|code|hybrid] | use <kbId> | pages | claims | graph
  push       <fileOrDir> [--kb <kbId>] [--compile]
             Upload file(s) or a directory as KB sources (optionally compile & wait)
  compile    [--kb <kbId>] [--mode init|update] [--wait]
             Trigger OKF wiki compilation and optionally wait for completion
  search     <query> [--kb <kbId>] [--path <hint>] [--limit <n>] [--mode hybrid|bm25|vector] [--json]
  read       <page> --section <anchor> [--kb <kbId>] [--provenance] [--json]
             Also supports shorthand: okfkb read <page>#<anchor>
  ask        <question> [--kb <kbId>] [--no-stream]
             Stream agent tool calls, answer tokens, and citations from /api/v1/ask
  pull       <outDir> [--kb <kbId>] [--format okf]
             Export and validate a full OKF v0.3 directory tree via @okf-kb/okf-core
  sync       plugins | list | add <type> | test <connId> | run <connId> | logs <connId> | delete <connId>
             Manage external connector sync pipelines (GitHub, GitLab, Feishu/Lark, custom plugins)
  mcp        install <claude|cursor|codex|antigravity> [--dry-run] [--project <path>]
             serve (local stdio-to-Remote-HTTP MCP bridge to <serverUrl>/mcp)

Global Options:
  --timeout <ms>     Network request timeout in milliseconds

Environment:
  OKFKB_CONFIG_DIR   Override config directory (default: ~/.okfkb)
  OKFKB_SERVER_URL   Override server URL
  OKFKB_API_KEY      Override Bearer API key
  OKFKB_WORKSPACE_ID Override active workspace ID
  OKFKB_KB_ID        Override default knowledge base ID
  OKFKB_TIMEOUT_MS   Default network request timeout in milliseconds

Run \`okfkb <command> --help\` for detailed usage.`;

type CommandHandler = (argv: readonly string[]) => Promise<void>;

const COMMANDS: Record<string, CommandHandler> = {
  login: loginCommand,
  status: statusCommand,
  doctor: doctorCommand,
  audit: auditCommand,
  workspace: workspaceCommand,
  kb: kbCommand,
  push: pushCommand,
  compile: compileCommand,
  search: searchCommand,
  read: readCommand,
  ask: askCommand,
  pull: pullCommand,
  sync: syncCommand,
  mcp: mcpCommand,
};

async function main(): Promise<void> {
  const { timeoutMs, rest } = extractGlobalOptions(process.argv.slice(2));
  if (timeoutMs !== undefined) {
    setDefaultRequestTimeoutMs(timeoutMs);
  }
  const first = rest[0];

  if (!first || first === "--help" || first === "-h" || first === "help") {
    process.stdout.write(`${ROOT_HELP}\n`);
    return;
  }

  if (first === "--version" || first === "-v") {
    process.stdout.write(`${CLI_VERSION}\n`);
    return;
  }

  const handler = COMMANDS[first];
  if (!handler) {
    throw new CliError(`Unknown command: ${first}\n\n${ROOT_HELP}`);
  }

  await handler(rest.slice(1));
}

main().catch((error: unknown) => {
  if (error instanceof CliError) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exitCode = error.exitCode;
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
