export const MCP_INSTALL_TARGETS = [
  "claude",
  "cursor",
  "codex",
  "antigravity",
  "opencode",
] as const;
export type McpInstallTarget = (typeof MCP_INSTALL_TARGETS)[number];
export const MCP_PROFILES = ["agent", "read", "full"] as const;
export type McpProfile = (typeof MCP_PROFILES)[number];
export const MCP_CLIENTS: Record<
  McpInstallTarget,
  [string, "json" | "toml", string, string]
> = {
  claude: ["Claude Code", "json", ".claude.json", ".mcp.json"],
  cursor: ["Cursor", "json", ".cursor/mcp.json", ".cursor/mcp.json"],
  codex: ["Codex", "toml", ".codex/config.toml", ".codex/config.toml"],
  antigravity: [
    "Antigravity",
    "json",
    ".gemini/config/mcp_config.json",
    ".agents/mcp_config.json",
  ],
  opencode: [
    "OpenCode",
    "json",
    ".config/opencode/opencode.json",
    "opencode.json",
  ],
};
export function mcpConnection({
  serverUrl,
  apiKey,
  kbId,
  workspaceId,
  profile,
}: {
  serverUrl: string;
  apiKey?: string;
  kbId?: string;
  workspaceId?: string;
  profile?: McpProfile;
}) {
  const qp = Object.entries({ kbId, workspaceId, profile })
    .flatMap(([key, value]) =>
      value ? [key + "=" + encodeURIComponent(value)] : [],
    )
    .join("&");
  const headers: Record<string, string> = {
    ...(apiKey && { Authorization: "Bearer " + apiKey }),
    ...(kbId && { "X-OKF-KB-Id": kbId }),
    ...(workspaceId && { "X-OKF-Workspace-Id": workspaceId }),
    ...(profile && { "X-OKF-MCP-Profile": profile }),
  };
  return {
    endpointUrl: serverUrl.replace(/\/+$/u, "") + "/mcp" + (qp ? "?" + qp : ""),
    headers,
  };
}
export function mcpJsonEntry(
  t: McpInstallTarget,
  url: string,
  headers: Record<string, string>,
) {
  const entry =
    t === "antigravity"
      ? { serverUrl: url, headers }
      : t === "cursor"
        ? { url, headers }
        : t === "opencode"
          ? { type: "remote", url, headers, enabled: true }
          : { type: "http", url, headers };
  return { key: t === "opencode" ? "mcp" : "mcpServers", entry };
}
const seg = (n: string) =>
  /^[A-Za-z0-9_-]+$/u.test(n) ? n : JSON.stringify(n);
export function mcpTomlBlock(
  name: string,
  url: string,
  headers: Record<string, string>,
) {
  const hdrs = Object.entries(headers)
    .map(([k, v]) => `${seg(k)} = ${JSON.stringify(v)}`)
    .join(", ");
  return `[mcp_servers.${seg(name)}]\nurl = ${JSON.stringify(url)}\nhttp_headers = { ${hdrs} }`;
}
