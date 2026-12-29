import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { errMsg, isRecord } from "@okf-kb/okf-core";
import { err } from "./args.js";
import type { CliConfig } from "./config.js";
import type { McpProfile } from "./mcp-install.js";
const reqId = (m: JSONRPCMessage) =>
  "id" in m &&
  "method" in m &&
  (typeof m.id === "string" || typeof m.id === "number")
    ? m.id
    : undefined;
export async function runMcpStdioBridge(
  cfg: Pick<CliConfig, "serverUrl" | "apiKey"> & {
    kbId?: string;
    profile?: McpProfile;
  },
) {
  const url = new URL(`${cfg.serverUrl.replace(/\/+$/u, "")}/mcp`);
  const kbId = cfg.kbId?.trim() || undefined;
  if (kbId) url.searchParams.set("kbId", kbId);
  if (cfg.profile) url.searchParams.set("profile", cfg.profile);
  const remote = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: {
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
        ...(kbId ? { "X-OKF-KB-Id": kbId } : {}),
        ...(cfg.profile ? { "X-OKF-MCP-Profile": cfg.profile } : {}),
      },
    },
  });
  const stdio = new StdioServerTransport();
  let closing = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await Promise.allSettled([remote.close(), stdio.close()]);
    resolveDone();
  };
  remote.onmessage = (msg) => {
    if (
      "result" in msg &&
      isRecord(msg.result) &&
      typeof msg.result.protocolVersion === "string" &&
      msg.result.protocolVersion.trim()
    )
      remote.setProtocolVersion(msg.result.protocolVersion);
    void stdio
      .send(msg)
      .catch((e: unknown) =>
        err(`[okfkb mcp serve] stdio send error: ${errMsg(e)}`),
      );
  };
  remote.onerror = (e) =>
    err(`[okfkb mcp serve] remote MCP error: ${e.message}`);
  stdio.onmessage = (msg) => {
    void remote.send(msg).catch((e: unknown) => {
      const detail = errMsg(e);
      err(`[okfkb mcp serve] remote forward error: ${detail}`);
      const id = reqId(msg);
      if (id !== undefined)
        void stdio
          .send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32603,
              message: `Remote MCP request failed: ${detail}`,
            },
          })
          .catch(() => undefined);
    });
  };
  stdio.onerror = (e) => err(`[okfkb mcp serve] stdio error: ${e.message}`);
  stdio.onclose = () => void shutdown();
  const onSig = () => void shutdown();
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);
  await remote.start();
  await stdio.start();
  err(`[okfkb mcp serve] stdio bridge active -> ${url.toString()}`);
  await done;
  process.off("SIGINT", onSig);
  process.off("SIGTERM", onSig);
}
