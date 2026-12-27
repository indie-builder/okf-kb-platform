import type { KbCitation } from "@okf-kb/shared";
import {
  CliError,
  parseCliArgs,
  parsePositiveInt,
  printJson,
  readStdinText,
} from "../args.js";
import { OkfKbClient, type AskPayload } from "../client.js";
import { loadConfig } from "../config.js";

const ASK_USAGE = `Usage: okfkb ask [<question>] [--stdin] [--kb <kbId>] [--workspace <wsId>] [--no-stream] [--mode auto|claude-agent-sdk|fallback] [--max-turns <n>] [--json]

Asks a question against your OKF knowledge base via the streaming Q&A agent.

Options:
  --kb <kbId>          Target knowledge base ID (repeatable; defaults to defaultKbId)
  --workspace <wsId>   Scope to workspace ID
  --no-stream          Wait for complete JSON response instead of streaming SSE events
  --mode <mode>        Agent mode: auto | claude-agent-sdk | fallback
  --max-turns <n>      Maximum agent reasoning turns (1-20)
  --stdin              Read question from standard input
  --json               Output raw JSON (implies --no-stream)`;

const VALID_ASK_MODES = new Set(["auto", "claude-agent-sdk", "fallback"]);

function compactToolInput(input: unknown): string {
  const serialized = JSON.stringify(input);
  if (!serialized) return "";
  return serialized.length > 140
    ? `${serialized.slice(0, 137)}...`
    : serialized;
}

function renderCitations(citations: readonly KbCitation[]): void {
  if (citations.length === 0) return;
  process.stdout.write("\nCitations:\n");
  for (let i = 0; i < citations.length; i += 1) {
    const citation = citations[i];
    const label = citation.title ? ` — ${citation.title}` : "";
    process.stdout.write(`  [${i + 1}] ${citation.ref}${label}\n`);
  }
}

export async function askCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string", multiple: true },
    workspace: { type: "string", short: "w" },
    "no-stream": { type: "boolean" },
    mode: { type: "string", short: "m" },
    "max-turns": { type: "string" },
    stdin: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${ASK_USAGE}\n`);
    return;
  }

  let question = parsed.positionals.join(" ").trim();
  if (parsed.booleans.stdin || (!question && !process.stdin.isTTY)) {
    const stdinText = (await readStdinText()).trim();
    if (stdinText) {
      question = question ? `${question}\n${stdinText}` : stdinText;
    }
  }
  if (!question) {
    throw new CliError(
      `Missing <question> argument (or pass --stdin).\n\n${ASK_USAGE}`,
    );
  }

  const rawMode = parsed.strings.mode;
  if (rawMode && !VALID_ASK_MODES.has(rawMode)) {
    throw new CliError(
      `Invalid --mode "${rawMode}". Expected auto, claude-agent-sdk, or fallback.`,
    );
  }

  const maxTurns = parsed.strings["max-turns"]
    ? parsePositiveInt(parsed.strings["max-turns"], "max-turns")
    : undefined;
  if (maxTurns !== undefined && maxTurns > 20) {
    throw new CliError("Option --max-turns must be between 1 and 20.");
  }

  const config = await loadConfig();
  const explicitKbs = parsed.multiStrings.kb ?? [];
  const explicitWorkspace = parsed.strings.workspace?.trim();
  const effectiveKbs =
    explicitKbs.length > 0
      ? explicitKbs
      : !explicitWorkspace && config.defaultKbId
        ? [config.defaultKbId]
        : [];
  const workspaceId = explicitWorkspace || config.workspaceId;

  const payload: AskPayload = {
    question,
    workspaceId,
    ...(effectiveKbs.length === 1
      ? { kbId: effectiveKbs[0], kbIds: effectiveKbs }
      : effectiveKbs.length > 1
        ? { kbIds: effectiveKbs }
        : {}),
    ...(rawMode ? { mode: rawMode as AskPayload["mode"] } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
  };

  const client = new OkfKbClient(config);

  if (parsed.booleans["no-stream"] || parsed.booleans.json) {
    const response = await client.askJson(payload);
    if (parsed.booleans.json) {
      printJson(response);
      return;
    }

    for (const call of response.toolCalls ?? []) {
      process.stdout.write(
        `[tool] ${call.tool}(${compactToolInput(call.input)})\n`,
      );
      if (call.summary) {
        process.stdout.write(`[result] ${call.tool}: ${call.summary}\n`);
      }
    }
    if ((response.toolCalls?.length ?? 0) > 0) {
      process.stdout.write("\n");
    }

    process.stdout.write(`${response.answer.trimEnd()}\n`);
    renderCitations(response.citations);
    process.stdout.write(`\n[mode: ${response.mode}]\n`);
    return;
  }

  let sawToolTrace = false;
  let sawDelta = false;
  let latestCitations: KbCitation[] = [];
  let doneAnswer: string | undefined;
  let doneMode: string | undefined;

  for await (const event of client.askStream(payload)) {
    switch (event.type) {
      case "tool_call":
        sawToolTrace = true;
        process.stdout.write(
          `[tool] ${event.tool}(${compactToolInput(event.input)})\n`,
        );
        break;
      case "tool_result":
        sawToolTrace = true;
        process.stdout.write(`[result] ${event.tool}: ${event.summary}\n`);
        break;
      case "delta":
        if (!sawDelta && sawToolTrace) {
          process.stdout.write("\n");
        }
        sawDelta = true;
        process.stdout.write(event.text);
        break;
      case "citations":
        latestCitations = event.citations;
        break;
      case "done":
        doneAnswer = event.answer;
        doneMode = event.mode;
        if (event.citations.length > 0) {
          latestCitations = event.citations;
        }
        break;
      case "error":
        throw new CliError(`Ask error: ${event.message}`);
    }
  }

  if (!sawDelta && doneAnswer) {
    if (sawToolTrace) {
      process.stdout.write("\n");
    }
    process.stdout.write(doneAnswer);
  }
  if (sawDelta || doneAnswer) {
    process.stdout.write("\n");
  }

  renderCitations(latestCitations);
  if (doneMode) {
    process.stdout.write(`\n[mode: ${doneMode}]\n`);
  }
}
