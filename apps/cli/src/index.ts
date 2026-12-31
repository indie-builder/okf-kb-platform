#!/usr/bin/env node
import { errMsg } from "@okf-kb/okf-core";
import * as A from "./args.js";
import { setDefaultRequestTimeoutMs } from "./client.js";
import { askCommand as ask } from "./commands/ask.js";
import { attestCommand as attest } from "./commands/attest.js";
import { auditCommand as audit } from "./commands/audit.js";
import {
  loginCommand as login,
  logoutCommand as logout,
  statusCommand as status,
  whoamiCommand as whoami,
} from "./commands/auth.js";
import { bundleCommand as bundle } from "./commands/bundle.js";
import { compileCommand as compile } from "./commands/compile.js";
import { contextCommand as context } from "./commands/context.js";
import { scenarioCommand } from "./commands/scenario.js";
import { evalCommand } from "./commands/eval.js";
import { evaluateScenarioCommand } from "./commands/eval-scenarios.js";
import { doctorCommand as doctor } from "./commands/doctor.js";
import { factSweepCommand as factSweep } from "./commands/fact-sweep.js";
import { faqCommand as faq } from "./commands/faq.js";
import { initCommand as init } from "./commands/init.js";
import { kbCommand as kb } from "./commands/kb.js";
import { mcpCommand as mcp } from "./commands/mcp.js";
import { pageCommand as page } from "./commands/page.js";
import { proposalCommand as proposal } from "./commands/proposal.js";
import { pullCommand as pull } from "./commands/pull.js";
import { pushCommand as push } from "./commands/push.js";
import { requestCommand as request } from "./commands/request.js";
import { readCommand as read } from "./commands/read.js";
import { searchCommand as search } from "./commands/search.js";
import { sourceCommand as source } from "./commands/source.js";
import { syncCommand as sync } from "./commands/sync.js";
import { verifyCommand as verify } from "./commands/verify.js";
import {
  apiKeyCommand as apiKey,
  workspaceCommand as workspace,
} from "./commands/workspace.js";
const VER = "0.1.0";
const ROOT_HELP = `okfkb v${VER} — CLI client for the OKF-KB Online Platform

Usage: okfkb [--timeout <ms>] [--no-color] <command> [subcommand] [options]

Commands:
  login      --server <url> [--email <email> | --api-key <key>] [--workspace <wsId>]
  whoami     [--json]  |  logout [--json]  |  status [--json]  |  doctor [--json]
  audit      [--workspace <wsId>] [--q <query>] [--role <role>] [--auth-type <type>] [--limit <n>] [--json]
  workspace  list | create <name> | use <wsId> | usage [wsId] | api-key <list|create|revoke>
  api-key    list | create <name> | revoke <keyId>
  kb         list | create <name> | update [kbId] | delete [kbId] | use <kbId> | pages | claims | graph | lint [kbId] | reindex [kbId] | import <bundleJsonOrDir> | verify <kbId> <page> | migrate-v03 <kbId> | share-pattern <kbId> <page> | pull-patterns <kbId> --from <sourceKbId>
  request    submit <question> | list [--team] [--status open|answered] | reply <id> --answer <text> [--source-page <path>]
  faq        list | add --question <q> --answer <a> | delete <faqId>
  source     list | read <sourceId> | sync <sourceId> | chunks <sourceId> | delete <sourceId>
  page       read <path> | put <path> | delete <path> | history [path] | diff <path> | rollback <path> | move <fromPath> <toPath>
  proposal   create <pagePath> | list | approve <proposalId> | reject <proposalId>
  fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]
  verify     --diff [range] [--kb <kbId>] [--files <csv>] [--fail-on-drift] [--prompt] [--json]
  push       <fileOrDir> [--kb <kbId>] [--max-size <size>] [--concurrency <n>] [--dry-run] [--compile]
  compile    [status <jobId> | jobs] [--kb <kbId>] [--mode init|update] [--compiler-mode ...] [--wait]
  search     <query> [--local <dir>] [--kb <kbId>] [--trust all|current|reviewed] [--path <hint>] [--limit <n>] [--mode graph|bm25|exact] [--expand-hops 0|1] [--include-raw] [--json]
  read       <page> [--section <anchor>] [--kb <kbId>] [--provenance] [--json]
  scenario  domains | domain | list | show | compile | save | evidence
  eval       generate | suites | suite <id> | delete <id> | run <id> | history | show <runId> | trace <runId> | rerun <runId>
  eval-scenarios <tasks.json> [--save <name>] [--kb <kbId> | --local <dir>] [--fail-on-miss] | --list | --show <id> | --replay <id>
  context    [query] [--scenarios | --scenario <path>] [--local <dir>] [--kb <kbId>] [--trust all|current|reviewed] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--format markdown|json] [--json]
  ask        [<question>] [--stdin] [--kb <kbId>] [--max-turns <n>] [--no-stream]
  pull       <outDir> [--kb <kbId>] [--format okf]
  bundle     pull <dir> [--kb <kbId>] [--dry-run] | push <dir> [--kb <kbId>] [--message <msg>] [--dry-run] | viz [dirOrOut] [--kb <kbId>] [--out <file>]
  attest     list | check <pagePath> --job-id <id> [--param k=v] [--params-json <json>] | approve <pagePath> | record-receipt --runtime <rt> --job-id <id> --artifact <strOr@file>
  sync       plugins | provision <type> | operations | list | add <type> | update <connId> | pause | resume | browse | test | run | logs | delete
  mcp        install <claude|cursor|codex|antigravity|opencode> [--kb <kbId>] [--workspace <wsId>] [--profile <agent|read|full>] [--dry-run] [--project <path>] | serve
  init       [--kb <kbId>] [--workspace <wsId>] [--targets <csv>] [--profile <agent|read|full>] [--ci <github|gitlab>] [--hook <pre-push>] [--dir <path>] [--no-mcp] [--dry-run] [--json]

Global Options: --timeout <ms>, --no-color
Environment: OKFKB_CONFIG_DIR, OKFKB_SERVER_URL, OKFKB_API_KEY, OKFKB_TOKEN, OKFKB_WORKSPACE_ID, OKFKB_KB_ID, OKFKB_TIMEOUT_MS, NO_COLOR
Run \`okfkb <command> --help\` for detailed usage.`;
const CMDS: Record<string, (argv: readonly string[]) => Promise<void>> = {
  login,
  whoami,
  logout,
  status,
  doctor,
  audit,
  workspace,
  "api-key": apiKey,
  kb,
  source,
  page,
  proposal,
  "fact-sweep": factSweep,
  request,
  faq,
  verify,
  push,
  compile,
  search,
  read,
  context,
  scenario: scenarioCommand,
  eval: evalCommand,
  "eval-scenarios": evaluateScenarioCommand,
  ask,
  pull,
  bundle,
  attest,
  sync,
  mcp,
  init,
};
async function main() {
  const { timeoutMs, noColor, rest } = A.extractGlobalOptions(
    process.argv.slice(2),
  );
  if (timeoutMs !== undefined) setDefaultRequestTimeoutMs(timeoutMs);
  if (noColor) process.env.NO_COLOR = "1";
  const [first, ...args] = rest;
  if (!first || first === "--help" || first === "-h" || first === "help")
    return A.out(ROOT_HELP);
  if (first === "--version" || first === "-v") return A.out(VER);
  const fn = CMDS[first];
  if (!fn) throw new A.CliError(`Unknown command: ${first}\n\n${ROOT_HELP}`);
  await fn(args);
}
main().catch((e: unknown) => {
  A.err(`Error: ${errMsg(e)}`);
  process.exitCode = e instanceof A.CliError ? e.exitCode : 1;
});
