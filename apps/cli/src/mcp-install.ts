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
] as const;

export type McpInstallTarget = (typeof MCP_INSTALL_TARGETS)[number];

export interface McpInstallOptions {
  dryRun?: boolean;
  project?: string;
  serverName?: string;
}

export interface McpInstallPlan {
  target: McpInstallTarget;
  displayName: string;
  format: "json" | "toml";
  configPath: string;
  endpointUrl: string;
  serverName: string;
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
};

export function isMcpInstallTarget(value: string): value is McpInstallTarget {
  return (MCP_INSTALL_TARGETS as readonly string[]).includes(value);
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

function mergeJsonMcpConfig(
  existingRaw: string | null,
  configPath: string,
  serverName: string,
  endpointUrl: string,
  apiKey: string,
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

  const existingServers = root.mcpServers;
  if (existingServers !== undefined && !isRecord(existingServers)) {
    throw new CliError(
      `Existing "mcpServers" field in ${configPath} must be a JSON object.`,
    );
  }

  const entry = {
    type: "http",
    url: endpointUrl,
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  };

  const merged: Record<string, unknown> = {
    ...root,
    mcpServers: {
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
  apiKey: string,
): string {
  const key = tomlKeySegment(serverName);
  const block = [
    `[mcp_servers.${key}]`,
    `url = ${tomlString(endpointUrl)}`,
    `http_headers = { Authorization = ${tomlString(`Bearer ${apiKey}`)} }`,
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
  const endpointUrl = `${config.serverUrl.replace(/\/+$/u, "")}/mcp`;
  const existing = await readExistingText(configPath);

  const content =
    spec.format === "json"
      ? mergeJsonMcpConfig(
          existing,
          configPath,
          serverName,
          endpointUrl,
          config.apiKey,
        )
      : mergeCodexTomlConfig(existing, serverName, endpointUrl, config.apiKey);

  return {
    target,
    displayName: spec.displayName,
    format: spec.format,
    configPath,
    endpointUrl,
    serverName,
    existed: existing !== null,
    changed: existing !== content,
    content,
  };
}

export async function applyMcpInstall(plan: McpInstallPlan): Promise<void> {
  await mkdir(path.dirname(plan.configPath), { recursive: true });
  await writeFile(plan.configPath, plan.content, "utf8");
}
