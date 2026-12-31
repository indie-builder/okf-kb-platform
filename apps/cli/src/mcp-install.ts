import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isMissing, isRecord } from "@okf-kb/okf-core";
import { CliError, parseJson } from "./args.js";
import type { CliConfig } from "./config.js";
import {
  MCP_CLIENTS,
  MCP_INSTALL_TARGETS,
  type McpInstallTarget,
  type McpProfile,
  mcpConnection,
  mcpJsonEntry,
  mcpTomlBlock,
} from "@okf-kb/shared";
export {
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
  type McpInstallTarget,
  type McpProfile,
} from "@okf-kb/shared";
export type McpInstallOptions = {
  dryRun?: boolean;
  project?: string;
  serverName?: string;
  kbId?: string;
  workspaceId?: string;
  profile?: McpProfile;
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
  const { key, entry } = mcpJsonEntry(t, url, headers);
  const srvs = root[key];
  if (srvs !== undefined && !isRecord(srvs))
    throw new CliError(
      `Existing "${key}" field in ${fp} must be a JSON object.`,
    );
  return `${JSON.stringify({ ...root, [key]: { ...(srvs ?? {}), [name]: entry } }, null, 2)}\n`;
}
function mergeToml(
  existing: string | null,
  name: string,
  url: string,
  headers: Record<string, string>,
) {
  const blk = mcpTomlBlock(name, url, headers);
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
  const [displayName, format, uRel, pRel] = MCP_CLIENTS[target];
  const configPath = path.join(
    o.project ? path.resolve(o.project) : os.homedir(),
    o.project ? pRel : uRel,
  );
  const serverName = o.serverName?.trim() || "okf-kb";
  const kbId = o.kbId?.trim() || undefined;
  const workspaceId = o.workspaceId?.trim() || undefined;
  const { endpointUrl, headers } = mcpConnection({
    ...cfg,
    kbId,
    workspaceId,
    profile: o.profile,
  });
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
    if (existing !== null && cfg.apiKey) await chmod(configPath, 0o600);
    await writeFile(configPath, content, { encoding: "utf8", mode: 0o600 });
  }
  return {
    target,
    displayName,
    format,
    configPath,
    endpointUrl,
    serverName,
    kbId,
    workspaceId,
    profile: o.profile,
    existed: existing !== null,
    changed,
    content,
    written,
  };
}
