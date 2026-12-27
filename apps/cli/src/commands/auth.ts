import { createInterface } from "node:readline/promises";
import {
  CliError,
  formatTable,
  maskSecret,
  parseCliArgs,
  printJson,
  readStdinText,
} from "../args.js";
import {
  OkfKbClient,
  type AuthMeResponse,
  type HealthResponse,
} from "../client.js";
import {
  DEFAULT_CLI_CONFIG,
  getConfigPath,
  loadConfig,
  normalizeServerUrl,
  readStoredConfig,
  removeStoredConfig,
  saveConfig,
  type CliAuthType,
} from "../config.js";

const LOGIN_USAGE = `Usage:
  okfkb login --server <url> [--email <email>] [--workspace <wsId>] [--json]
  okfkb login --server <url> --api-key <key> [--workspace <wsId>] [--json]

Authenticates via email/password (storing an okf_ses_* CLI session token) or
an API key validated against /api/v1/auth/me, and saves config to ~/.okfkb/config.json
(overrideable via OKFKB_CONFIG_DIR).`;

const WHOAMI_USAGE = `Usage: okfkb whoami [--json]

Displays authenticated identity, auth kind, system role, active workspace role,
effective scopes, and accessible workspaces from /api/v1/auth/me.`;

const LOGOUT_USAGE = `Usage: okfkb logout [--json]

Revokes the active CLI session via /api/v1/auth/logout and removes stored credentials
from ~/.okfkb/config.json (overrideable via OKFKB_CONFIG_DIR).`;

const STATUS_USAGE = `Usage: okfkb status [--json]

Displays local CLI configuration, authenticated identity/role, live server health,
and active workspace/KB.`;

function formatActor(me: AuthMeResponse): string {
  if (me.user) {
    return `${me.user.name} <${me.user.email}>`;
  }
  if (me.principal.apiKeyId) {
    return `API Key ${me.principal.apiKeyId}`;
  }
  return me.principal.kind;
}

function formatScopes(scopes: readonly string[] | null | undefined): string {
  if (!scopes || scopes.length === 0) return "all (role default)";
  return scopes.join(", ");
}

function formatAllowedKbs(
  allowedKbIds: readonly string[] | null | undefined,
): string {
  if (!allowedKbIds) return "all";
  if (allowedKbIds.length === 0) return "(none)";
  return allowedKbIds.join(", ");
}

function maskConfigForJson(input: {
  serverUrl: string;
  authType: CliAuthType;
  credential: string;
  workspaceId: string;
  defaultKbId?: string | null;
}) {
  return {
    serverUrl: input.serverUrl,
    authType: input.authType,
    ...(input.authType === "session"
      ? { token: maskSecret(input.credential) }
      : { apiKey: maskSecret(input.credential) }),
    workspaceId: input.workspaceId,
    ...(input.defaultKbId !== undefined
      ? { defaultKbId: input.defaultKbId }
      : {}),
  };
}

async function promptEmail(existingEmail?: string): Promise<string> {
  if (existingEmail?.trim()) return existingEmail.trim();
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: true,
  });
  try {
    const answer = await rl.question("Email: ");
    return answer.trim();
  } finally {
    rl.close();
  }
}

async function promptMaskedPassword(): Promise<string> {
  process.stderr.write("Password: ");
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();

  return new Promise<string>((resolve, reject) => {
    let password = "";

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const char of text) {
        const code = char.charCodeAt(0);
        if (char === "\r" || char === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(password);
          return;
        }
        if (code === 3) {
          cleanup();
          process.stderr.write("\n");
          reject(new CliError("Login cancelled.", 130));
          return;
        }
        if (code === 4) {
          cleanup();
          process.stderr.write("\n");
          resolve(password);
          return;
        }
        if (code === 127 || code === 8) {
          if (password.length > 0) {
            password = password.slice(0, -1);
            process.stderr.write("\b \b");
          }
          continue;
        }
        if (code >= 32) {
          password += char;
          process.stderr.write("*");
        }
      }
    };

    stdin.on("data", onData);
  });
}

async function readCredentials(
  explicitEmail?: string,
): Promise<{ email: string; password: string }> {
  if (!process.stdin.isTTY) {
    const raw = await readStdinText();
    const lines = raw.split(/\r?\n/u);
    if (explicitEmail?.trim()) {
      return {
        email: explicitEmail.trim(),
        password: lines[0] ?? "",
      };
    }
    return {
      email: (lines[0] ?? "").trim(),
      password: lines[1] ?? "",
    };
  }

  const email = await promptEmail(explicitEmail);
  const password = await promptMaskedPassword();
  return { email, password };
}

export async function loginCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    server: { type: "string", short: "s" },
    "api-key": { type: "string", short: "k" },
    email: { type: "string", short: "e" },
    workspace: { type: "string", short: "w" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${LOGIN_USAGE}\n`);
    return;
  }

  const rawServer = parsed.strings.server;
  if (!rawServer) {
    throw new CliError(`Missing required option --server.\n\n${LOGIN_USAGE}`);
  }

  const serverUrl = normalizeServerUrl(rawServer);
  const existing = await readStoredConfig();
  const rawApiKey = parsed.strings["api-key"]?.trim();
  const requestedWorkspace = parsed.strings.workspace?.trim();

  if (!rawApiKey) {
    const { email, password } = await readCredentials(parsed.strings.email);
    if (!email) {
      throw new CliError("Email is required for password login.");
    }
    if (!password) {
      throw new CliError("Password is required for password login.");
    }

    const authClient = new OkfKbClient({ serverUrl });
    const loginResult = await authClient.loginWithPassword(email, password);
    const client = new OkfKbClient({ serverUrl, token: loginResult.token });
    const [health, me] = await Promise.all([
      client.health(),
      client.getAuthMe().catch(() => null),
    ]);

    const workspaces = me?.workspaces ?? loginResult.workspaces;
    const findWorkspace = (target: string) =>
      workspaces.find((ws) => ws.id === target || ws.slug === target);

    let workspaceId: string;
    if (requestedWorkspace) {
      const matched = findWorkspace(requestedWorkspace);
      if (workspaces.length > 0 && !matched) {
        throw new CliError(
          `Workspace "${requestedWorkspace}" is not accessible for this account.`,
        );
      }
      workspaceId = matched?.id ?? requestedWorkspace;
    } else if (
      existing?.serverUrl === serverUrl &&
      findWorkspace(existing.workspaceId)
    ) {
      workspaceId = findWorkspace(existing.workspaceId)!.id;
    } else {
      workspaceId = workspaces[0]?.id ?? DEFAULT_CLI_CONFIG.workspaceId;
    }

    const activeWs = findWorkspace(workspaceId);
    const keepKb =
      existing &&
      existing.serverUrl === serverUrl &&
      existing.workspaceId === workspaceId
        ? existing.defaultKbId
        : undefined;

    const configPath = await saveConfig({
      serverUrl,
      authType: "session",
      token: loginResult.token,
      workspaceId,
      ...(keepKb ? { defaultKbId: keepKb } : {}),
    });

    const maskedConfig = maskConfigForJson({
      serverUrl,
      authType: "session",
      credential: loginResult.token,
      workspaceId,
      ...(keepKb ? { defaultKbId: keepKb } : {}),
    });
    const user = me?.user ?? loginResult.user;
    const principal = me?.principal ?? {
      kind: "session" as const,
      systemRole: user.systemRole,
    };

    if (parsed.booleans.json) {
      printJson({
        configPath,
        config: maskedConfig,
        health,
        principal,
        user,
        activeWorkspace: activeWs
          ? {
              id: activeWs.id,
              slug: activeWs.slug,
              name: activeWs.name,
              role: activeWs.role ?? null,
              ...(activeWs.permissions
                ? { permissions: activeWs.permissions }
                : {}),
            }
          : null,
        workspacesCount: workspaces.length,
      });
      return;
    }

    process.stdout.write(
      [
        `Logged in to ${serverUrl}`,
        `  Config:     ${configPath}`,
        `  Auth:       session (${maskSecret(loginResult.token)})`,
        `  User:       ${user.name} <${user.email}> [${user.systemRole}]`,
        `  Workspace:  ${workspaceId}${activeWs ? ` (${activeWs.name})${activeWs.role ? ` [role: ${activeWs.role}]` : ""}` : ""} (${workspaces.length} accessible)`,
        `  Health:     ${health.status}${health.version ? ` (v${health.version})` : ""}${health.storageMode ? ` [${health.storageMode}]` : ""}`,
      ].join("\n") + "\n",
    );
    return;
  }

  const client = new OkfKbClient({ serverUrl, apiKey: rawApiKey });
  const health = await client.health();

  let me: AuthMeResponse | null = null;
  let fallbackWorkspaces: { id: string; slug: string; name: string }[] = [];
  try {
    me = await client.getAuthMe();
  } catch (error) {
    if (
      error instanceof CliError &&
      (error.status === 404 || error.status === 405)
    ) {
      fallbackWorkspaces = await client.listWorkspaces();
    } else {
      throw error;
    }
  }

  const accessibleWorkspaces = me ? me.workspaces : fallbackWorkspaces;
  const findWorkspace = (target: string) =>
    accessibleWorkspaces.find((ws) => ws.id === target || ws.slug === target);

  let workspaceId: string;
  if (requestedWorkspace) {
    const matched = findWorkspace(requestedWorkspace);
    if (me && accessibleWorkspaces.length > 0 && !matched) {
      throw new CliError(
        `Workspace "${requestedWorkspace}" is not accessible with this credential.`,
      );
    }
    workspaceId = matched?.id ?? requestedWorkspace;
  } else if (
    existing?.serverUrl === serverUrl &&
    findWorkspace(existing.workspaceId)
  ) {
    workspaceId = findWorkspace(existing.workspaceId)!.id;
  } else {
    workspaceId = accessibleWorkspaces[0]?.id ?? DEFAULT_CLI_CONFIG.workspaceId;
  }

  const activeMeWs = me?.workspaces.find((ws) => ws.id === workspaceId) ?? null;
  const activeWsName =
    activeMeWs?.name ?? findWorkspace(workspaceId)?.name ?? undefined;
  const authType: CliAuthType =
    me?.principal.kind === "session" || rawApiKey.startsWith("okf_ses_")
      ? "session"
      : "api_key";

  const keepKb =
    existing &&
    existing.serverUrl === serverUrl &&
    existing.workspaceId === workspaceId
      ? existing.defaultKbId
      : undefined;

  const configPath = await saveConfig({
    serverUrl,
    authType,
    ...(authType === "session" ? { token: rawApiKey } : { apiKey: rawApiKey }),
    workspaceId,
    ...(keepKb ? { defaultKbId: keepKb } : {}),
  });

  const maskedConfig = maskConfigForJson({
    serverUrl,
    authType,
    credential: rawApiKey,
    workspaceId,
    ...(keepKb ? { defaultKbId: keepKb } : {}),
  });

  if (parsed.booleans.json) {
    printJson({
      configPath,
      config: maskedConfig,
      health,
      ...(me
        ? {
            principal: me.principal,
            user: me.user,
            activeWorkspace: activeMeWs
              ? {
                  id: activeMeWs.id,
                  slug: activeMeWs.slug,
                  name: activeMeWs.name,
                  role: activeMeWs.role,
                  permissions: activeMeWs.permissions,
                }
              : null,
          }
        : {}),
      workspacesCount: accessibleWorkspaces.length,
    });
    return;
  }

  const lines = [
    `Logged in to ${serverUrl}`,
    `  Config:      ${configPath}`,
    `  Auth:        ${me?.principal.kind ?? authType} (${maskSecret(rawApiKey)})`,
    ...(me
      ? [`  Actor:       ${formatActor(me)} [${me.principal.systemRole}]`]
      : []),
    `  Workspace:   ${workspaceId}${activeWsName ? ` (${activeWsName})` : ""}${activeMeWs ? ` [role: ${activeMeWs.role}]` : ""} (${accessibleWorkspaces.length} accessible)`,
    ...(me
      ? [
          `  Scopes:      ${formatScopes(me.principal.scopes)}`,
          `  Allowed KBs: ${formatAllowedKbs(me.principal.allowedKbIds)}`,
        ]
      : []),
    `  Health:      ${health.status}${health.version ? ` (v${health.version})` : ""}${health.storageMode ? ` [${health.storageMode}]` : ""}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

export async function whoamiCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${WHOAMI_USAGE}\n`);
    return;
  }

  const config = await loadConfig();
  const client = new OkfKbClient(config);
  const me = await client.getAuthMe();
  const activeWs =
    me.workspaces.find(
      (ws) => ws.id === config.workspaceId || ws.slug === config.workspaceId,
    ) ?? null;

  if (parsed.booleans.json) {
    printJson({
      serverUrl: config.serverUrl,
      activeWorkspaceId: config.workspaceId,
      activeWorkspace: activeWs
        ? {
            id: activeWs.id,
            slug: activeWs.slug,
            name: activeWs.name,
            role: activeWs.role,
            permissions: activeWs.permissions,
          }
        : null,
      principal: me.principal,
      user: me.user,
      workspaces: me.workspaces,
    });
    return;
  }

  const lines = [
    `Server:       ${config.serverUrl}`,
    `Identity:     ${formatActor(me)}`,
    `Auth Kind:    ${me.principal.kind}`,
    `System Role:  ${me.principal.systemRole}`,
    ...(me.principal.apiKeyId
      ? [`API Key ID:   ${me.principal.apiKeyId}`]
      : []),
    `Workspace:    ${config.workspaceId}${activeWs ? ` (${activeWs.name}) [role: ${activeWs.role}]` : " (not in accessible workspaces)"}`,
    `Scopes:       ${formatScopes(me.principal.scopes)}`,
    `Allowed KBs:  ${formatAllowedKbs(me.principal.allowedKbIds)}`,
    ...(activeWs ? [`Permissions:  ${activeWs.permissions.join(", ")}`] : []),
  ];

  process.stdout.write(`${lines.join("\n")}\n`);

  if (me.workspaces.length > 0) {
    const rows = me.workspaces.map((ws) => [
      ws.id === config.workspaceId || ws.slug === config.workspaceId ? "*" : "",
      ws.id,
      ws.slug,
      ws.name,
      ws.role,
    ]);
    process.stdout.write(
      `\nWorkspaces:\n${formatTable(["", "ID", "SLUG", "NAME", "ROLE"], rows)}\n`,
    );
  }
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

  const stored = await readStoredConfig();
  let serverRevoked = false;
  if (stored) {
    const client = new OkfKbClient(stored);
    try {
      const res = await client.logout();
      serverRevoked = res.ok;
    } catch {
      serverRevoked = false;
    }
  }

  const result = await removeStoredConfig();
  if (parsed.booleans.json) {
    printJson({
      configPath: result.path,
      removed: result.removed,
      serverRevoked,
    });
    return;
  }

  process.stdout.write(
    result.removed
      ? `Logged out${serverRevoked ? " (server session revoked)" : ""} and removed ${result.path}\n`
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
  const authType = config.authType ?? "api_key";
  const client = new OkfKbClient(config);

  let health: HealthResponse | null = null;
  let healthError: string | undefined;
  try {
    health = await client.health();
  } catch (error) {
    healthError = error instanceof Error ? error.message : String(error);
  }

  let me: AuthMeResponse | null = null;
  let activeWorkspaceName: string | undefined;
  let activeWorkspaceRole: string | undefined;
  let activeKbName: string | undefined;
  let activeKbPages: number | undefined;

  if (health) {
    try {
      me = await client.getAuthMe();
      const matched = me.workspaces.find(
        (ws) => ws.id === config.workspaceId || ws.slug === config.workspaceId,
      );
      activeWorkspaceName = matched?.name;
      activeWorkspaceRole = matched?.role;
    } catch {
      try {
        const workspaces = await client.listWorkspaces();
        activeWorkspaceName = workspaces.find(
          (ws) =>
            ws.id === config.workspaceId || ws.slug === config.workspaceId,
        )?.name;
      } catch {
        activeWorkspaceName = undefined;
      }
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
      config: maskConfigForJson({
        serverUrl: config.serverUrl,
        authType,
        credential: config.apiKey,
        workspaceId: config.workspaceId,
        defaultKbId: config.defaultKbId ?? null,
      }),
      health,
      ...(healthError ? { healthError } : {}),
      identity: me
        ? {
            kind: me.principal.kind,
            systemRole: me.principal.systemRole,
            user: me.user,
            apiKeyId: me.principal.apiKeyId ?? null,
            scopes: me.principal.scopes ?? null,
            allowedKbIds: me.principal.allowedKbIds ?? null,
          }
        : null,
      activeWorkspaceName: activeWorkspaceName ?? null,
      activeWorkspaceRole: activeWorkspaceRole ?? null,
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
    `Auth:        ${authType} (${maskSecret(config.apiKey)})`,
    ...(me
      ? [
          `Identity:    ${formatActor(me)} [${me.principal.kind}, ${me.principal.systemRole}]`,
        ]
      : []),
    `Health:      ${
      health
        ? `${health.status}${health.version ? ` (v${health.version})` : ""}${health.runtime ? ` runtime=${health.runtime}` : ""}${health.storageMode ? ` storage=${health.storageMode}` : ""}`
        : `unreachable (${healthError ?? "unknown error"})`
    }`,
    `Workspace:   ${config.workspaceId}${activeWorkspaceName ? ` (${activeWorkspaceName})` : ""}${activeWorkspaceRole ? ` [role: ${activeWorkspaceRole}]` : ""}`,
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
