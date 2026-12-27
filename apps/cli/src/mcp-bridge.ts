import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { CliConfig } from "./config.js";
import type { McpProfile } from "./mcp-install.js";

function getRequestId(message: JSONRPCMessage): string | number | undefined {
  if (
    "id" in message &&
    "method" in message &&
    (typeof message.id === "string" || typeof message.id === "number")
  ) {
    return message.id;
  }
  return undefined;
}

function extractProtocolVersion(message: JSONRPCMessage): string | undefined {
  if (!("result" in message)) return undefined;
  const result = message.result;
  if (typeof result !== "object" || result === null) return undefined;
  const version = (result as Record<string, unknown>).protocolVersion;
  return typeof version === "string" && version.trim() ? version : undefined;
}

export async function runMcpStdioBridge(
  config: Pick<CliConfig, "serverUrl" | "apiKey"> & {
    kbId?: string;
    profile?: McpProfile;
  },
): Promise<void> {
  const endpointUrl = new URL(`${config.serverUrl.replace(/\/+$/u, "")}/mcp`);
  const kbId = config.kbId?.trim() || undefined;
  const profile = config.profile;
  if (kbId) {
    endpointUrl.searchParams.set("kbId", kbId);
  }
  if (profile) {
    endpointUrl.searchParams.set("profile", profile);
  }

  const headers: Record<string, string> = {
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    ...(kbId ? { "X-OKF-KB-Id": kbId } : {}),
    ...(profile ? { "X-OKF-MCP-Profile": profile } : {}),
  };

  const remote = new StreamableHTTPClientTransport(endpointUrl, {
    requestInit: { headers },
  });
  const stdio = new StdioServerTransport();

  let closing = false;
  let resolveDone: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await Promise.allSettled([remote.close(), stdio.close()]);
    resolveDone?.();
  };

  remote.onmessage = (message) => {
    const protocolVersion = extractProtocolVersion(message);
    if (protocolVersion) {
      remote.setProtocolVersion(protocolVersion);
    }
    void stdio.send(message).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[okfkb mcp serve] stdio send error: ${detail}\n`);
    });
  };

  remote.onerror = (error) => {
    process.stderr.write(
      `[okfkb mcp serve] remote MCP error: ${error.message}\n`,
    );
  };

  stdio.onmessage = (message) => {
    void remote.send(message).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `[okfkb mcp serve] remote forward error: ${detail}\n`,
      );
      const id = getRequestId(message);
      if (id !== undefined) {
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
      }
    });
  };

  stdio.onerror = (error) => {
    process.stderr.write(`[okfkb mcp serve] stdio error: ${error.message}\n`);
  };

  stdio.onclose = () => {
    void shutdown();
  };

  const onSignal = (): void => {
    void shutdown();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  await remote.start();
  await stdio.start();

  process.stderr.write(
    `[okfkb mcp serve] stdio bridge active -> ${endpointUrl.toString()}\n`,
  );

  await done;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
