#!/usr/bin/env node
import { CliError, extractGlobalOptions, setNoColor } from "./args.js";
import { setDefaultRequestTimeoutMs } from "./client.js";
import { askCommand } from "./commands/ask.js";
import { auditCommand } from "./commands/audit.js";
import {
  loginCommand,
  logoutCommand,
  statusCommand,
  whoamiCommand,
} from "./commands/auth.js";
import { compileCommand } from "./commands/compile.js";
import { contextCommand } from "./commands/context.js";
import { doctorCommand } from "./commands/doctor.js";
import { factSweepCommand } from "./commands/fact-sweep.js";
import { faqCommand } from "./commands/faq.js";
import { initCommand } from "./commands/init.js";
import { kbCommand } from "./commands/kb.js";
import { mcpCommand } from "./commands/mcp.js";
import { pageCommand } from "./commands/page.js";
import { proposalCommand } from "./commands/proposal.js";
import { pullCommand } from "./commands/pull.js";
import { pushCommand } from "./commands/push.js";
import { readCommand } from "./commands/read.js";
import { searchCommand } from "./commands/search.js";
import { sourceCommand } from "./commands/source.js";
import { syncCommand } from "./commands/sync.js";
import { verifyCommand } from "./commands/verify.js";
import { apiKeyCommand, workspaceCommand } from "./commands/workspace.js";

const CLI_VERSION = "0.1.0";

const ROOT_HELP = `okfkb v${CLI_VERSION} — CLI client for the OKF-KB Online Platform

Usage:
  okfkb [--timeout <ms>] [--no-color] <command> [subcommand] [options]

Commands:
  login      --server <url> [--email <email> | --api-key <key>] [--workspace <wsId>]
             Authenticate via password session or API key and save config to ~/.okfkb/config.json
  whoami     [--json]
             Display authenticated identity, system/workspace role, scopes, and accessible workspaces
  logout     [--json]
             Revoke active session via /api/v1/auth/logout and remove stored credentials
  status     Show config, authenticated identity/role, live server health, and active workspace/KB
  doctor     [--json]
             Check config, /health/ready (DB/Redis/Docreader/ObjectStore), API auth, and /mcp reachability
  audit      [--workspace <wsId>] [--limit <n>] [--json]
             Display workspace governance audit logs
  workspace  list | create <name> | use <wsId> | usage [wsId] | api-key <list|create|revoke>
  api-key    list | create <name> | revoke <keyId>
             Manage workspace API keys
  kb         list | create <name> | update [kbId] | delete [kbId] | use <kbId> | pages | claims | graph | lint [kbId] | reindex [kbId] | import <bundleJsonOrDir>
  faq        list | add --question <q> --answer <a> | delete <faqId>
             Manage standard Q&A (FAQ) entries in a knowledge base
  source     list | sync <sourceId> | chunks <sourceId> | delete <sourceId>
             Manage knowledge base data sources
  page       read <path> | put <path> | delete <path> | history [path] | diff <path> | rollback <path> | move <fromPath> <toPath>
             Manage OKF wiki pages and Git revision history
  proposal   create <pagePath> | list | approve <proposalId> | reject <proposalId>
             Submit and review OKF page revision proposals
  fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]
             Tri-state fact sweep (authoritative in-place, restatement link refactor, historical preserved)
  verify     --diff [range] [--kb <kbId>] [--files <csv>] [--fail-on-drift] [--prompt] [--json]
             Check local git changes for claim/source drift against the knowledge base
  push       <fileOrDir> [--kb <kbId>] [--max-size <size>] [--concurrency <n>] [--dry-run] [--compile]
             Upload file(s) or a directory as KB sources (optionally compile & wait)
  compile    [status <jobId> | jobs] [--kb <kbId>] [--mode init|update] [--compiler-mode ...] [--wait]
             Trigger OKF wiki compilation or inspect compile jobs
  search     <query> [--local <dir>] [--kb <kbId>] [--path <hint>] [--limit <n>] [--mode bm25|exact|hybrid] [--json]
  read       <page> [--section <anchor>] [--kb <kbId>] [--provenance] [--json]
             Read a full page or exact H2 sections (also supports <page>#<anchor>)
  context    [query] [--local <dir>] [--kb <kbId>] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--format markdown|json] [--json]
             Pack token-budgeted OKF context Markdown for coding agents and local harnesses
  ask        [<question>] [--stdin] [--kb <kbId>] [--max-turns <n>] [--no-stream]
             Stream agent tool calls, answer tokens, and citations from /api/v1/ask
  pull       <outDir> [--kb <kbId>] [--format okf]
             Export and validate a full OKF v0.3 directory tree via @okf-kb/okf-core
  sync       plugins | list | add <type> | update <connId> | pause | resume | browse | test | run | logs | delete
             Manage external connector sync pipelines (GitHub, GitLab, Feishu/Lark, custom plugins)
  mcp        install <claude|cursor|codex|antigravity|opencode> [--kb <kbId>] [--profile <agent|read|full>] [--dry-run] [--project <path>]
             serve [--kb <kbId>] [--profile <agent|read|full>] (local stdio-to-Remote-HTTP MCP bridge to <serverUrl>/mcp)
  init       [--kb <kbId>] [--workspace <wsId>] [--targets <csv>] [--profile <agent|read|full>] [--ci <github|gitlab>] [--dir <path>] [--no-mcp] [--dry-run] [--json]
             Bootstrap AGENTS.md, CLAUDE.md, Cursor rules, okf-kb skill, project MCP configs, and CI drift gates

Global Options:
  --timeout <ms>     Network request timeout in milliseconds
  --no-color         Disable ANSI colored output

Environment:
  OKFKB_CONFIG_DIR   Override config directory (default: ~/.okfkb)
  OKFKB_SERVER_URL   Override server URL
  OKFKB_API_KEY      Override Bearer API key
  OKFKB_TOKEN        Override Bearer session token
  OKFKB_WORKSPACE_ID Override active workspace ID
  OKFKB_KB_ID        Override default knowledge base ID
  OKFKB_TIMEOUT_MS   Default network request timeout in milliseconds
  NO_COLOR           Disable ANSI colored output

Run \`okfkb <command> --help\` for detailed usage.`;

type CommandHandler = (argv: readonly string[]) => Promise<void>;

const COMMANDS: Record<string, CommandHandler> = {
  login: loginCommand,
  whoami: whoamiCommand,
  logout: logoutCommand,
  status: statusCommand,
  doctor: doctorCommand,
  audit: auditCommand,
  workspace: workspaceCommand,
  "api-key": apiKeyCommand,
  kb: kbCommand,
  source: sourceCommand,
  page: pageCommand,
  proposal: proposalCommand,
  "fact-sweep": factSweepCommand,
  faq: faqCommand,
  verify: verifyCommand,
  push: pushCommand,
  compile: compileCommand,
  search: searchCommand,
  read: readCommand,
  context: contextCommand,
  ask: askCommand,
  pull: pullCommand,
  sync: syncCommand,
  mcp: mcpCommand,
  init: initCommand,
};

async function main(): Promise<void> {
  const { timeoutMs, noColor, rest } = extractGlobalOptions(
    process.argv.slice(2),
  );
  if (timeoutMs !== undefined) {
    setDefaultRequestTimeoutMs(timeoutMs);
  }
  if (noColor) {
    setNoColor(true);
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
