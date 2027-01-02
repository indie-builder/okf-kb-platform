import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

const MCP_SERVER_NAME = "e2e_step";
const BRIDGE_ID_PREFIX = "__agy_acp_bridge_";

const rawArgs = process.argv.slice(2);
const thoughtIdx = rawArgs.indexOf("--thought-level");
const thoughtLevel =
  thoughtIdx >= 0 ? rawArgs[thoughtIdx + 1]?.trim() || undefined : undefined;
const agyArgs = rawArgs.filter(
  (_, i) => i !== thoughtIdx && (thoughtIdx < 0 || i !== thoughtIdx + 1),
);

const agyDataDir = path.join(os.homedir(), ".gemini", "antigravity-cli");
const mcpStepDir = path.join(agyDataDir, "mcp", MCP_SERVER_NAME);
const brainDir = path.join(agyDataDir, "brain");

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isWithin = (baseDir: string, targetPath: string) => {
  const rel = path.relative(baseDir, targetPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

const forEachLine = (
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
) => {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buf += chunk;
    for (let idx = buf.indexOf("\n"); idx !== -1; idx = buf.indexOf("\n")) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) onLine(line);
    }
  });
};

const isInternalStepRead = (
  toolCall: Record<string, unknown>,
  sessionIds: Set<string>,
) => {
  if (toolCall.name !== "read_file") return false;
  const rawInput = isRecord(toolCall.rawInput)
    ? toolCall.rawInput
    : isRecord(toolCall.args)
      ? toolCall.args
      : undefined;
  const rawPath = rawInput?.Path;
  if (typeof rawPath !== "string" || !rawPath) return false;
  const resolved = path.resolve(rawPath);
  if (isWithin(mcpStepDir, resolved) && resolved.endsWith(".json")) {
    return true;
  }
  return [...sessionIds].some((sid) =>
    isWithin(path.join(brainDir, sid, ".system_generated", "steps"), resolved),
  );
};

const normalizeStepMcpCall = (
  toolCall: Record<string, unknown>,
  mcpCallIds: Set<string>,
) => {
  const id =
    typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : undefined;
  const rawInput = isRecord(toolCall.rawInput)
    ? toolCall.rawInput
    : isRecord(toolCall.args)
      ? toolCall.args
      : undefined;
  const isStepCall =
    toolCall.name === "call_mcp_tool" &&
    rawInput?.ServerName === MCP_SERVER_NAME &&
    typeof rawInput.ToolName === "string";
  if (!isStepCall && (!id || !mcpCallIds.has(id))) return toolCall;
  if (id) mcpCallIds.add(id);
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(toolCall).filter(([key]) => key !== "kind"),
  );
  const prevMeta = isRecord(out._meta) ? out._meta : {};
  out._meta = { ...prevMeta, is_mcp_tool_call: true };
  if (isStepCall) {
    out.rawInput = {
      server: rawInput.ServerName,
      tool: rawInput.ToolName,
      arguments: rawInput.Arguments ?? {},
    };
  }
  return out;
};

const child = spawn("agy", agyArgs.length > 0 ? agyArgs : ["acp"], {
  stdio: ["pipe", "pipe", "inherit"],
});

const sendToAgy = (msg: Record<string, unknown>) => {
  if (!child.stdin.destroyed) {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  }
};

const sendToClient = (msg: Record<string, unknown>) => {
  if (!process.stdout.destroyed) {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }
};

type HeldAction =
  | { kind: "reply"; original: Record<string, unknown> }
  | { kind: "forward"; promptRequest: Record<string, unknown> };

const pendingNewIds = new Set<unknown>();
const pendingSetModelIds = new Map<unknown, string>();
const activeSessionIds = new Set<string>();
const appliedThoughtSessions = new Set<string>();
const heldActions = new Map<string, HeldAction>();
const mcpCallIds = new Set<string>();
const suppressedReadIds = new Set<string>();
let internalSeq = 0;

const sendThoughtLevel = (
  sessionId: string,
  level: string,
  action: HeldAction,
) => {
  const internalId = `${BRIDGE_ID_PREFIX}${++internalSeq}`;
  heldActions.set(internalId, action);
  sendToAgy({
    jsonrpc: "2.0",
    id: internalId,
    method: "session/set_config_option",
    params: {
      sessionId,
      configId: "thought_level",
      value: level,
    },
  });
};

forEachLine(process.stdin, (line) => {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed)) {
    if (!child.stdin.destroyed) child.stdin.write(`${line}\n`);
    return;
  }
  if (parsed.id !== undefined) {
    if (parsed.method === "session/new") {
      pendingNewIds.add(parsed.id);
    } else if (
      parsed.method === "session/set_config_option" &&
      isRecord(parsed.params) &&
      typeof parsed.params.sessionId === "string"
    ) {
      if (parsed.params.configId === "model") {
        pendingSetModelIds.set(parsed.id, parsed.params.sessionId);
      } else if (parsed.params.configId === "thought_level") {
        appliedThoughtSessions.add(parsed.params.sessionId);
      }
    }
  }
  if (
    thoughtLevel &&
    parsed.id !== undefined &&
    parsed.method === "session/prompt" &&
    isRecord(parsed.params) &&
    typeof parsed.params.sessionId === "string" &&
    !appliedThoughtSessions.has(parsed.params.sessionId)
  ) {
    appliedThoughtSessions.add(parsed.params.sessionId);
    sendThoughtLevel(parsed.params.sessionId, thoughtLevel, {
      kind: "forward",
      promptRequest: parsed,
    });
    return;
  }
  sendToAgy(parsed);
});

forEachLine(child.stdout, (line) => {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed)) {
    if (!process.stdout.destroyed) process.stdout.write(`${line}\n`);
    return;
  }

  if (parsed.id !== undefined && pendingNewIds.has(parsed.id)) {
    pendingNewIds.delete(parsed.id);
    if (
      isRecord(parsed.result) &&
      typeof parsed.result.sessionId === "string"
    ) {
      activeSessionIds.add(parsed.result.sessionId);
    }
    sendToClient(parsed);
    return;
  }

  if (typeof parsed.id === "string" && heldActions.has(parsed.id)) {
    const action = heldActions.get(parsed.id)!;
    heldActions.delete(parsed.id);
    if (action.kind === "forward") {
      if (parsed.error !== undefined) {
        sendToClient({
          jsonrpc: "2.0",
          id: action.promptRequest.id,
          error: parsed.error,
        });
      } else {
        sendToAgy(action.promptRequest);
      }
      return;
    }
    const { original } = action;
    if (parsed.error !== undefined) {
      sendToClient({ jsonrpc: "2.0", id: original.id, error: parsed.error });
    } else if (
      isRecord(original.result) &&
      isRecord(parsed.result) &&
      Array.isArray(parsed.result.configOptions)
    ) {
      sendToClient({
        ...original,
        result: {
          ...original.result,
          configOptions: parsed.result.configOptions,
        },
      });
    } else {
      sendToClient(original);
    }
    return;
  }

  if (parsed.id !== undefined && pendingSetModelIds.has(parsed.id)) {
    const sessionId = pendingSetModelIds.get(parsed.id)!;
    pendingSetModelIds.delete(parsed.id);
    if (thoughtLevel && parsed.error === undefined) {
      appliedThoughtSessions.add(sessionId);
      sendThoughtLevel(sessionId, thoughtLevel, {
        kind: "reply",
        original: parsed,
      });
      return;
    }
    sendToClient(parsed);
    return;
  }

  if (
    parsed.method === "session/update" &&
    isRecord(parsed.params) &&
    isRecord(parsed.params.update)
  ) {
    const update = parsed.params.update;
    if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      const toolCallId =
        typeof update.toolCallId === "string" ? update.toolCallId : undefined;
      if (
        isInternalStepRead(update, activeSessionIds) ||
        (toolCallId !== undefined && suppressedReadIds.has(toolCallId))
      ) {
        if (toolCallId !== undefined) suppressedReadIds.add(toolCallId);
        return;
      }
      sendToClient({
        ...parsed,
        params: {
          ...parsed.params,
          update: normalizeStepMcpCall(update, mcpCallIds),
        },
      });
      return;
    }
  }

  if (
    parsed.method === "session/request_permission" &&
    isRecord(parsed.params) &&
    isRecord(parsed.params.toolCall)
  ) {
    const toolCall = parsed.params.toolCall;
    if (isInternalStepRead(toolCall, activeSessionIds)) {
      const options = Array.isArray(parsed.params.options)
        ? parsed.params.options.filter(isRecord)
        : [];
      const allow =
        options.find((o) => o.kind === "allow_once") ??
        options.find((o) => o.kind === "allow_always");
      sendToAgy({
        jsonrpc: "2.0",
        id: parsed.id,
        result: {
          outcome: allow
            ? { outcome: "selected", optionId: allow.optionId }
            : { outcome: "cancelled" },
        },
      });
      return;
    }
    sendToClient({
      ...parsed,
      params: {
        ...parsed.params,
        toolCall: normalizeStepMcpCall(toolCall, mcpCallIds),
      },
    });
    return;
  }

  sendToClient(parsed);
});

child.stdin.on("error", () => undefined);
process.stdout.on("error", () => undefined);
process.stdin.on("end", () => {
  if (!child.stdin.destroyed) child.stdin.end();
});
process.on("SIGTERM", () => {
  child.kill("SIGTERM");
});
process.on("SIGINT", () => {
  child.kill("SIGINT");
});
child.on("error", (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
