import type { KbCitation } from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
const ASK_USAGE = `Usage: okfkb ask [<question>] [--stdin] [--kb <kbId>] [--workspace <wsId>] [--no-stream] [--mode auto|claude-agent-sdk|fallback] [--max-turns <n>] [--json]
Ask a question against your OKF knowledge base via the streaming Q&A agent.`;
const compact = (v: unknown) => {
  const s = JSON.stringify(v) ?? "";
  return s.length > 140 ? `${s.slice(0, 137)}...` : s;
};
const renderCits = (cits: readonly KbCitation[]) => {
  if (cits.length)
    A.out(
      `\nCitations:\n${cits.map((c, i) => `  [${i + 1}] ${c.ref}${c.title ? ` — ${c.title}` : ""}`).join("\n")}`,
    );
};
export async function askCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "kb:m workspace:s:w no-stream:b mode:s:m max-turns:s stdin:b json:b help:b:h",
    ASK_USAGE,
  );
  if (!p) return;
  let question = p.positionals.join(" ").trim();
  if (p.booleans.stdin || (!question && !process.stdin.isTTY)) {
    const t = (await A.readStdinText()).trim();
    if (t) question = question ? `${question}\n${t}` : t;
  }
  if (!question)
    throw new A.CliError(
      `Missing <question> argument (or pass --stdin).\n\n${ASK_USAGE}`,
    );
  const mode = A.parseOptEnum(
    p.strings.mode,
    ["auto", "claude-agent-sdk", "fallback"] as const,
    "--mode",
  );
  const maxTurns = A.parseOptInt(p.strings["max-turns"], "max-turns");
  if (maxTurns !== undefined && maxTurns > 20)
    throw new A.CliError("Option --max-turns must be between 1 and 20.");
  const { config, client } = await createClient();
  const payload = { question, ...A.resolveKbScope(p, config), mode, maxTurns };
  if (p.booleans["no-stream"] || p.booleans.json) {
    const res = await client.askJson(payload);
    if (p.booleans.json) return A.printJson(res);
    for (const c of res.toolCalls ?? []) {
      A.out(`[tool] ${c.tool}(${compact(c.input)})`);
      if (c.summary) A.out(`[result] ${c.tool}: ${c.summary}`);
    }
    if (res.toolCalls?.length) A.out("");
    A.out(res.answer.trimEnd());
    renderCits(res.citations);
    return A.out(`\n[mode: ${res.mode}]`);
  }
  let [sawTrace, sawDelta] = [false, false];
  let citations: KbCitation[] = [];
  let doneAnswer: string | undefined;
  let doneMode: string | undefined;
  for await (const ev of client.askStream(payload)) {
    if (ev.type === "tool_call") {
      sawTrace = true;
      A.out(`[tool] ${ev.tool}(${compact(ev.input)})`);
    } else if (ev.type === "tool_result") {
      sawTrace = true;
      A.out(`[result] ${ev.tool}: ${ev.summary}`);
    } else if (ev.type === "delta") {
      if (!sawDelta && sawTrace) process.stdout.write("\n");
      sawDelta = true;
      process.stdout.write(ev.text);
    } else if (ev.type === "citations") citations = ev.citations;
    else if (ev.type === "done") {
      [doneAnswer, doneMode] = [ev.answer, ev.mode];
      if (ev.citations.length) citations = ev.citations;
    } else if (ev.type === "error")
      throw new A.CliError(`Ask error: ${ev.message}`);
  }
  if (!sawDelta && doneAnswer)
    process.stdout.write(`${sawTrace ? "\n" : ""}${doneAnswer}`);
  if (sawDelta || doneAnswer) process.stdout.write("\n");
  renderCits(citations);
  if (doneMode) A.out(`\n[mode: ${doneMode}]`);
}
