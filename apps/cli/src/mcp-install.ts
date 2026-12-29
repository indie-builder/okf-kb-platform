import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isMissing, isRecord } from "@okf-kb/okf-core";
import { CliError, parseJson } from "./args.js";
import type { CliConfig } from "./config.js";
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
export type McpInstallOptions = {
  dryRun?: boolean;
  project?: string;
  serverName?: string;
  kbId?: string;
  profile?: McpProfile;
};
const SPECS: Record<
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
export const isMcpInstallTarget = (v: string): v is McpInstallTarget =>
  (MCP_INSTALL_TARGETS as readonly string[]).includes(v);
function mergeJson(
  t: McpInstallTarget,
  existing: string | null,
  fp: string,
  name: string,
  url: string,
  headers: Record<string, string>,
) {
  let root: Record<string, unknown> = {};
  if (existing?.trim()) {
    const p = parseJson(
      existing,
      `Existing MCP config is not valid JSON: ${fp}`,
    );
    if (!isRecord(p))
      throw new CliError(
        `Existing MCP config root must be a JSON object: ${fp}`,
      );
    root = { ...p };
  }
  const key = t === "opencode" ? "mcp" : "mcpServers";
  const srvs = root[key];
  if (srvs !== undefined && !isRecord(srvs))
    throw new CliError(
      `Existing "${key}" field in ${fp} must be a JSON object.`,
    );
  const entry =
    t === "antigravity"
      ? { serverUrl: url, headers }
      : t === "cursor"
        ? { url, headers }
        : t === "opencode"
          ? { type: "remote", url, headers, enabled: true }
          : { type: "http", url, headers };
  return `${JSON.stringify({ ...root, [key]: { ...(srvs ?? {}), [name]: entry } }, null, 2)}\n`;
}
const seg = (n: string) =>
  /^[A-Za-z0-9_-]+$/u.test(n) ? n : JSON.stringify(n);
function mergeToml(
  existing: string | null,
  name: string,
  url: string,
  headers: Record<string, string>,
) {
  const hdrs = Object.entries(headers)
    .map(([k, v]) => `${seg(k)} = ${JSON.stringify(v)}`)
    .join(", ");
  const blk = `[mcp_servers.${seg(name)}]\nurl = ${JSON.stringify(url)}\nhttp_headers = { ${hdrs} }`;
  if (!existing?.trim()) return `${blk}\n`;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pat = new RegExp(`^\\[mcp_servers\\.(?:${esc}|"${esc}")\\]\\s*$`, "u");
  const ls = existing.split(/\r?\n/u);
  const s = ls.findIndex((l) => pat.test(l.trim()));
  if (s === -1) return `${existing.replace(/\s+$/u, "")}\n\n${blk}\n`;
  let e = s + 1;
  while (e < ls.length && !ls[e].trim().startsWith("[")) e += 1;
  return `${[ls.slice(0, s).join("\n").replace(/\s+$/u, ""), blk, ls.slice(e).join("\n").replace(/^\s+/u, "")].filter(Boolean).join("\n\n")}\n`;
}
export async function installMcpConfig(
  target: McpInstallTarget,
  cfg: Pick<CliConfig, "serverUrl" | "apiKey">,
  o: McpInstallOptions = {},
) {
  const [displayName, format, uRel, pRel] = SPECS[target];
  const configPath = path.join(
    o.project ? path.resolve(o.project) : os.homedir(),
    o.project ? pRel : uRel,
  );
  const serverName = o.serverName?.trim() || "okf-kb";
  const kbId = o.kbId?.trim() || undefined;
  const qp = new URLSearchParams();
  if (kbId) qp.set("kbId", kbId);
  if (o.profile) qp.set("profile", o.profile);
  const qs = qp.toString();
  const endpointUrl = `${cfg.serverUrl.replace(/\/+$/u, "")}/mcp${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.apiKey}`,
    ...(kbId ? { "X-OKF-KB-Id": kbId } : {}),
    ...(o.profile ? { "X-OKF-MCP-Profile": o.profile } : {}),
  };
  const existing = await readFile(configPath, "utf8").catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
  const content =
    format === "json"
      ? mergeJson(
          target,
          existing,
          configPath,
          serverName,
          endpointUrl,
          headers,
        )
      : mergeToml(existing, serverName, endpointUrl, headers);
  const changed = existing !== content;
  const written = !o.dryRun && changed;
  if (written) {
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, content, "utf8");
  }
  return {
    target,
    displayName,
    format,
    configPath,
    endpointUrl,
    serverName,
    kbId,
    profile: o.profile,
    existed: existing !== null,
    changed,
    content,
    written,
  };
}
