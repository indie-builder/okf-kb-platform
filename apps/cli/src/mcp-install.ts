import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CliError } from "./args.js";
import type { CliConfig } from "./config.js";

export const MCP_INSTALL_TARGETS = [
  "claude",
  "cursor",
  "codex",
  "antigravity",
  "opencode",
] as const;

export type McpInstallTarget = (typeof MCP_INSTALL_TARGETS)[number];
export type McpTarget = McpInstallTarget;

export const MCP_PROFILES = ["agent", "read", "full"] as const;

export type McpProfile = (typeof MCP_PROFILES)[number];

export interface McpInstallOptions {
  dryRun?: boolean;
  project?: string;
  serverName?: string;
  kbId?: string;
  profile?: McpProfile;
}

export interface McpInstallPlan {
  target: McpInstallTarget;
  displayName: string;
  format: "json" | "toml";
  configPath: string;
  endpointUrl: string;
  serverName: string;
  kbId?: string;
  profile?: McpProfile;
  existed: boolean;
  changed: boolean;
  content: string;
}

interface TargetSpec {
  displayName: string;
  format: "json" | "toml";
  userRelativePath: string;
  projectRelativePath: string;
}

const TARGET_SPECS: Record<McpInstallTarget, TargetSpec> = {
  claude: {
    displayName: "Claude Code",
    format: "json",
    userRelativePath: ".claude.json",
    projectRelativePath: ".mcp.json",
  },
  cursor: {
    displayName: "Cursor",
    format: "json",
    userRelativePath: path.join(".cursor", "mcp.json"),
    projectRelativePath: path.join(".cursor", "mcp.json"),
  },
  codex: {
    displayName: "Codex",
    format: "toml",
    userRelativePath: path.join(".codex", "config.toml"),
    projectRelativePath: path.join(".codex", "config.toml"),
  },
  antigravity: {
    displayName: "Antigravity",
    format: "json",
    userRelativePath: path.join(".gemini", "config", "mcp_config.json"),
    projectRelativePath: path.join(".agents", "mcp_config.json"),
  },
  opencode: {
    displayName: "OpenCode",
    format: "json",
    userRelativePath: path.join(".config", "opencode", "opencode.json"),
    projectRelativePath: "opencode.json",
  },
};

export function isMcpInstallTarget(value: string): value is McpInstallTarget {
  return (MCP_INSTALL_TARGETS as readonly string[]).includes(value);
}

export function isMcpProfile(value: string): value is McpProfile {
  return (MCP_PROFILES as readonly string[]).includes(value);
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function readExistingText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function buildMcpHeaders(
  apiKey: string,
  kbId?: string,
  profile?: McpProfile,
): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    ...(kbId ? { "X-OKF-KB-Id": kbId } : {}),
    ...(profile ? { "X-OKF-MCP-Profile": profile } : {}),
  };
}

function buildJsonServerEntry(
  target: McpInstallTarget,
  endpointUrl: string,
  headers: Record<string, string>,
): Record<string, unknown> {
  if (target === "antigravity") {
    return { serverUrl: endpointUrl, headers };
  }
  if (target === "cursor") {
    return { url: endpointUrl, headers };
  }
  if (target === "opencode") {
    return {
      type: "remote",
      url: endpointUrl,
      headers,
      enabled: true,
    };
  }
  return {
    type: "http",
    url: endpointUrl,
    headers,
  };
}

function mergeJsonMcpConfig(
  target: McpInstallTarget,
  existingRaw: string | null,
  configPath: string,
  serverName: string,
  endpointUrl: string,
  headers: Record<string, string>,
): string {
  let root: Record<string, unknown> = {};
  if (existingRaw && existingRaw.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch {
      throw new CliError(
        `Existing MCP config is not valid JSON: ${configPath}`,
      );
    }
    if (!isRecord(parsed)) {
      throw new CliError(
        `Existing MCP config root must be a JSON object: ${configPath}`,
      );
    }
    root = { ...parsed };
  }

  const rootKey = target === "opencode" ? "mcp" : "mcpServers";
  const existingServers = root[rootKey];
  if (existingServers !== undefined && !isRecord(existingServers)) {
    throw new CliError(
      `Existing "${rootKey}" field in ${configPath} must be a JSON object.`,
    );
  }

  const entry = buildJsonServerEntry(target, endpointUrl, headers);

  const merged: Record<string, unknown> = {
    ...root,
    [rootKey]: {
      ...(existingServers ?? {}),
      [serverName]: entry,
    },
  };

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlKeySegment(name: string): string {
  return /^[A-Za-z0-9_-]+$/u.test(name) ? name : tomlString(name);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function mergeCodexTomlConfig(
  existingRaw: string | null,
  serverName: string,
  endpointUrl: string,
  headers: Record<string, string>,
): string {
  const key = tomlKeySegment(serverName);
  const headerPairs = Object.entries(headers)
    .map(([k, v]) => `${tomlKeySegment(k)} = ${tomlString(v)}`)
    .join(", ");
  const block = [
    `[mcp_servers.${key}]`,
    `url = ${tomlString(endpointUrl)}`,
    `http_headers = { ${headerPairs} }`,
  ].join("\n");

  if (!existingRaw || existingRaw.trim().length === 0) {
    return `${block}\n`;
  }

  const escapedRaw = escapeRegExp(serverName);
  const headerPattern = new RegExp(
    `^\\[mcp_servers\\.(?:${escapedRaw}|"${escapedRaw}")\\]\\s*$`,
    "u",
  );
  const lines = existingRaw.split(/\r?\n/u);
  const startIndex = lines.findIndex((line) => headerPattern.test(line.trim()));

  if (startIndex === -1) {
    const trimmed = existingRaw.replace(/\s+$/u, "");
    return `${trimmed}\n\n${block}\n`;
  }

  let endIndex = startIndex + 1;
  while (endIndex < lines.length) {
    const trimmed = lines[endIndex].trim();
    if (trimmed.startsWith("[") && !trimmed.startsWith("[[")) {
      break;
    }
    if (trimmed.startsWith("[[")) {
      break;
    }
    endIndex += 1;
  }

  const before = lines.slice(0, startIndex).join("\n").replace(/\s+$/u, "");
  const after = lines.slice(endIndex).join("\n").replace(/^\s+/u, "");
  const parts = [before, block, after].filter((part) => part.length > 0);
  return `${parts.join("\n\n")}\n`;
}

export async function planMcpInstall(
  target: McpInstallTarget,
  config: Pick<CliConfig, "serverUrl" | "apiKey">,
  options: McpInstallOptions = {},
): Promise<McpInstallPlan> {
  const spec = TARGET_SPECS[target];
  const rootDir = options.project
    ? path.resolve(options.project)
    : os.homedir();
  const configPath = path.join(
    rootDir,
    options.project ? spec.projectRelativePath : spec.userRelativePath,
  );
  const serverName = options.serverName?.trim() || "okf-kb";
  const kbId = options.kbId?.trim() || undefined;
  const profile = options.profile;
  const baseEndpoint = `${config.serverUrl.replace(/\/+$/u, "")}/mcp`;
  const params = new URLSearchParams();
  if (kbId) params.set("kbId", kbId);
  if (profile) params.set("profile", profile);
  const queryString = params.toString();
  const endpointUrl = queryString
    ? `${baseEndpoint}?${queryString}`
    : baseEndpoint;
  const headers = buildMcpHeaders(config.apiKey, kbId, profile);
  const existing = await readExistingText(configPath);

  const content =
    spec.format === "json"
      ? mergeJsonMcpConfig(
          target,
          existing,
          configPath,
          serverName,
          endpointUrl,
          headers,
        )
      : mergeCodexTomlConfig(existing, serverName, endpointUrl, headers);

  return {
    target,
    displayName: spec.displayName,
    format: spec.format,
    configPath,
    endpointUrl,
    serverName,
    ...(kbId ? { kbId } : {}),
    ...(profile ? { profile } : {}),
    existed: existing !== null,
    changed: existing !== content,
    content,
  };
}

export async function applyMcpInstall(plan: McpInstallPlan): Promise<void> {
  await mkdir(path.dirname(plan.configPath), { recursive: true });
  await writeFile(plan.configPath, plan.content, "utf8");
}

export interface McpInstallResult extends McpInstallPlan {
  written: boolean;
}

export async function installMcpConfig(
  target: McpInstallTarget,
  config: Pick<CliConfig, "serverUrl" | "apiKey">,
  options: McpInstallOptions = {},
): Promise<McpInstallResult> {
  const plan = await planMcpInstall(target, config, options);
  const written = !options.dryRun && plan.changed;
  if (written) {
    await applyMcpInstall(plan);
  }
  return { ...plan, written };
}
