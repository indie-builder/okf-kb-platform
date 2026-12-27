import { CliError, maskSecret, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient, type HealthResponse } from "../client.js";
import {
  DEFAULT_CLI_CONFIG,
  getConfigPath,
  loadConfig,
  normalizeServerUrl,
  readStoredConfig,
  removeStoredConfig,
  saveConfig,
  type CliConfig,
} from "../config.js";

const LOGIN_USAGE = `Usage: okfkb login --server <url> --api-key <key> [--workspace <wsId>] [--json]

Verifies credentials against /api/v1/workspaces and saves config to ~/.okfkb/config.json
(overrideable via OKFKB_CONFIG_DIR).`;

const LOGOUT_USAGE = `Usage: okfkb logout [--json]

Removes stored credentials from ~/.okfkb/config.json
(overrideable via OKFKB_CONFIG_DIR).`;

const STATUS_USAGE = `Usage: okfkb status [--json]

Displays local CLI configuration, live server health, and active workspace/KB.`;

export async function loginCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    server: { type: "string", short: "s" },
    "api-key": { type: "string", short: "k" },
    workspace: { type: "string", short: "w" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${LOGIN_USAGE}\n`);
    return;
  }

  const rawServer = parsed.strings.server;
  const rawApiKey = parsed.strings["api-key"];
  if (!rawServer) {
    throw new CliError(`Missing required option --server.\n\n${LOGIN_USAGE}`);
  }
  if (!rawApiKey) {
    throw new CliError(`Missing required option --api-key.\n\n${LOGIN_USAGE}`);
  }

  const serverUrl = normalizeServerUrl(rawServer);
  const apiKey = rawApiKey.trim();
  const existing = await readStoredConfig();
  const workspaceId =
    parsed.strings.workspace?.trim() ||
    existing?.workspaceId ||
    DEFAULT_CLI_CONFIG.workspaceId;

  const client = new OkfKbClient({ serverUrl, apiKey });
  const [health, workspaces] = await Promise.all([
    client.health(),
    client.listWorkspaces(),
  ]);

  const keepKb =
    existing &&
    existing.serverUrl === serverUrl &&
    existing.workspaceId === workspaceId
      ? existing.defaultKbId
      : undefined;

  const nextConfig: CliConfig = {
    serverUrl,
    apiKey,
    workspaceId,
    ...(keepKb ? { defaultKbId: keepKb } : {}),
  };
  const configPath = await saveConfig(nextConfig);
  const maskedConfig = {
    serverUrl: nextConfig.serverUrl,
    apiKey: maskSecret(nextConfig.apiKey),
    workspaceId: nextConfig.workspaceId,
    ...(nextConfig.defaultKbId ? { defaultKbId: nextConfig.defaultKbId } : {}),
  };

  if (parsed.booleans.json) {
    printJson({
      configPath,
      config: maskedConfig,
      health,
      workspacesCount: workspaces.length,
    });
    return;
  }

  process.stdout.write(
    [
      `Logged in to ${serverUrl}`,
      `  Config:     ${configPath}`,
      `  API Key:    ${maskSecret(apiKey)}`,
      `  Workspace:  ${workspaceId} (${workspaces.length} accessible)`,
      `  Health:     ${health.status}${health.version ? ` (v${health.version})` : ""}${health.storageMode ? ` [${health.storageMode}]` : ""}`,
    ].join("\n") + "\n",
  );
}

export async function logoutCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${LOGOUT_USAGE}\n`);
    return;
  }

  const result = await removeStoredConfig();
  if (parsed.booleans.json) {
    printJson({ configPath: result.path, removed: result.removed });
    return;
  }

  process.stdout.write(
    result.removed
      ? `Logged out and removed ${result.path}\n`
      : `No stored credentials found at ${result.path}\n`,
  );
}

export async function statusCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${STATUS_USAGE}\n`);
    return;
  }

  const configPath = getConfigPath();
  const stored = await readStoredConfig();
  const config = await loadConfig();
  const client = new OkfKbClient(config);

  let health: HealthResponse | null = null;
  let healthError: string | undefined;
  try {
    health = await client.health();
  } catch (error) {
    healthError = error instanceof Error ? error.message : String(error);
  }

  let activeWorkspaceName: string | undefined;
  let activeKbName: string | undefined;
  let activeKbPages: number | undefined;

  if (health) {
    try {
      const workspaces = await client.listWorkspaces();
      activeWorkspaceName = workspaces.find(
        (ws) => ws.id === config.workspaceId || ws.slug === config.workspaceId,
      )?.name;
    } catch {
      activeWorkspaceName = undefined;
    }

    if (config.defaultKbId) {
      try {
        const kbs = await client.listKbs(config.workspaceId);
        const match = kbs.find((kb) => kb.id === config.defaultKbId);
        activeKbName = match?.name;
        activeKbPages = match?.pageCount;
      } catch {
        activeKbName = undefined;
      }
    }
  }

  if (parsed.booleans.json) {
    printJson({
      configPath,
      configFileExists: stored !== null,
      config: {
        serverUrl: config.serverUrl,
        apiKey: maskSecret(config.apiKey),
        workspaceId: config.workspaceId,
        defaultKbId: config.defaultKbId ?? null,
      },
      health,
      ...(healthError ? { healthError } : {}),
      activeWorkspaceName: activeWorkspaceName ?? null,
      activeKbName: activeKbName ?? null,
      activeKbPages: activeKbPages ?? null,
    });
    if (!health) {
      process.exitCode = 1;
    }
    return;
  }

  const lines = [
    `Config:      ${configPath}${stored ? "" : " (defaults, not saved)"}`,
    `Server:      ${config.serverUrl}`,
    `API Key:     ${maskSecret(config.apiKey)}`,
    `Health:      ${
      health
        ? `${health.status}${health.version ? ` (v${health.version})` : ""}${health.runtime ? ` runtime=${health.runtime}` : ""}${health.storageMode ? ` storage=${health.storageMode}` : ""}`
        : `unreachable (${healthError ?? "unknown error"})`
    }`,
    `Workspace:   ${config.workspaceId}${activeWorkspaceName ? ` (${activeWorkspaceName})` : ""}`,
    `Default KB:  ${
      config.defaultKbId
        ? `${config.defaultKbId}${activeKbName ? ` (${activeKbName})` : ""}${activeKbPages !== undefined ? ` [${activeKbPages} pages]` : ""}`
        : "(none)"
    }`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);

  if (!health) {
    process.exitCode = 1;
  }
}
