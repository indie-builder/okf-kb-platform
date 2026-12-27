import { createInterface } from "node:readline/promises";
import { errMsg } from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import * as A from "../args.js";
import {
  createClient,
  OkfKbClient,
  type AuthMeResponse,
  type HealthResponse,
} from "../client.js";
import * as CFG from "../config.js";
const LOGIN_USAGE = `Usage: okfkb login --server <url> [--email <email> | --api-key <key>] [--workspace <wsId>] [--json]
Authenticate via email/password or API key and save config to ~/.okfkb/config.json (OKFKB_CONFIG_DIR).`;
const WHOAMI_USAGE = `Usage: okfkb whoami [--json]\nDisplay authenticated identity, roles, scopes, and workspaces from /api/v1/auth/me.`;
const LOGOUT_USAGE = `Usage: okfkb logout [--json]\nRevoke active CLI session via /api/v1/auth/logout and remove stored credentials.`;
const STATUS_USAGE = `Usage: okfkb status [--json]\nDisplay local CLI config, authenticated identity/role, server health, and active workspace/KB.`;
type WsLike = {
  id: string;
  slug: string;
  name: string;
  role?: string;
  permissions?: string[];
};
const actorStr = (me: AuthMeResponse) =>
  me.user
    ? `${me.user.name} <${me.user.email}>`
    : me.principal.apiKeyId
      ? `API Key ${me.principal.apiKeyId}`
      : me.principal.kind;
const scopesStr = (s?: readonly string[] | null) =>
  s?.length ? s.join(", ") : "all (role default)";
const kbsStr = (k?: readonly string[] | null) =>
  !k ? "all" : k.length ? k.join(", ") : "(none)";
const findWs = <T extends { id: string; slug: string }>(
  ws: readonly T[],
  id: string,
) => ws.find((w) => w.id === id || w.slug === id);
const wsSummary = (w: WsLike | null) =>
  w && {
    id: w.id,
    slug: w.slug,
    name: w.name,
    role: w.role ?? null,
    permissions: w.permissions,
  };
async function promptPassword(): Promise<string> {
  process.stderr.write("Password: ");
  const { stdin } = process;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise<string>((resolve, reject) => {
    let pw = "";
    const end = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      process.stderr.write("\n");
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of typeof chunk === "string"
        ? chunk
        : chunk.toString("utf8")) {
        const c = ch.charCodeAt(0);
        if (ch === "\r" || ch === "\n" || c === 4) {
          end();
          return resolve(pw);
        }
        if (c === 3) {
          end();
          return reject(new A.CliError("Login cancelled.", 130));
        }
        if ((c === 127 || c === 8) && pw) {
          pw = pw.slice(0, -1);
          process.stderr.write("\b \b");
        } else if (c >= 32) {
          pw += ch;
          process.stderr.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}
async function readCreds(explicitEmail?: string) {
  if (!process.stdin.isTTY) {
    const ls = (await A.readStdinText()).split(/\r?\n/u);
    return explicitEmail?.trim()
      ? { email: explicitEmail.trim(), password: ls[0] ?? "" }
      : { email: (ls[0] ?? "").trim(), password: ls[1] ?? "" };
  }
  let email = explicitEmail?.trim() ?? "";
  if (!email) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });
    try {
      email = (await rl.question("Email: ")).trim();
    } finally {
      rl.close();
    }
  }
  return { email, password: await promptPassword() };
}
export async function loginCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "server:s:s api-key:s:k email:s:e workspace:s:w json:b help:b:h",
    LOGIN_USAGE,
  );
  if (!p) return;
  if (!p.strings.server)
    throw new A.CliError(`Missing required option --server.\n\n${LOGIN_USAGE}`);
  const serverUrl = CFG.normalizeServerUrl(p.strings.server);
  const existing = await CFG.readStoredConfig();
  const rawKey = p.strings["api-key"]?.trim();
  const reqWs = p.strings.workspace?.trim();
  const isPw = !rawKey;
  let cred: string;
  let health: HealthResponse;
  let me: AuthMeResponse | null = null;
  let wss: WsLike[] = [];
  let loginUser: AuthMeResponse["user"] = null;
  if (isPw) {
    const { email, password } = await readCreds(p.strings.email);
    if (!email || !password)
      throw new A.CliError(
        `${!email ? "Email" : "Password"} is required for password login.`,
      );
    const r = await new OkfKbClient({ serverUrl }).p<{
      user: S.User;
      workspaces: WsLike[];
      token: string;
    }>("/api/v1/auth/login", undefined, { email, password, clientType: "cli" });
    [cred, loginUser] = [r.token, r.user];
    const cl = new OkfKbClient({ serverUrl, token: cred });
    [health, me] = await Promise.all([
      cl.health(),
      cl.getAuthMe().catch(() => null),
    ]);
    wss = me?.workspaces ?? r.workspaces;
  } else {
    cred = rawKey!;
    const cl = new OkfKbClient({ serverUrl, apiKey: cred });
    health = await cl.health();
    try {
      me = await cl.getAuthMe();
    } catch (e) {
      if (e instanceof A.CliError && (e.status === 404 || e.status === 405))
        wss = await cl.listWorkspaces();
      else throw e;
    }
    if (me) wss = me.workspaces;
  }
  let wsId: string;
  if (reqWs) {
    const m = findWs(wss, reqWs);
    if ((isPw || me) && wss.length && !m)
      throw new A.CliError(
        `Workspace "${reqWs}" is not accessible ${isPw ? "for this account" : "with this credential"}.`,
      );
    wsId = m?.id ?? reqWs;
  } else
    wsId =
      (existing?.serverUrl === serverUrl
        ? findWs(wss, existing.workspaceId)?.id
        : undefined) ??
      wss[0]?.id ??
      CFG.DEFAULT_CLI_CONFIG.workspaceId;
  const activeWs = findWs(wss, wsId) ?? null;
  const authType: CFG.CliAuthType =
    isPw || me?.principal.kind === "session" || cred.startsWith("okf_ses_")
      ? "session"
      : "api_key";
  const defaultKbId =
    existing?.serverUrl === serverUrl && existing.workspaceId === wsId
      ? existing.defaultKbId
      : undefined;
  const saved = {
    serverUrl,
    authType,
    apiKey: cred,
    workspaceId: wsId,
    defaultKbId,
  };
  const configPath = await CFG.saveConfig({
    ...saved,
    ...(authType === "session" ? { token: cred } : {}),
  });
  const user = me?.user ?? loginUser;
  const principal =
    me?.principal ??
    (isPw && user
      ? { kind: "session" as const, systemRole: user.systemRole }
      : undefined);
  if (p.booleans.json)
    return A.printJson({
      configPath,
      config: CFG.maskConfig(saved),
      health,
      ...(principal
        ? { principal, user, activeWorkspace: wsSummary(activeWs) }
        : {}),
      workspacesCount: wss.length,
    });
  A.outLines(
    `Logged in to ${serverUrl}`,
    `  Config:      ${configPath}`,
    `  Auth:        ${me?.principal.kind ?? authType} (${A.maskSecret(cred)})`,
    isPw && user
      ? `  User:        ${user.name} <${user.email}> [${user.systemRole}]`
      : me && `  Actor:       ${actorStr(me)} [${me.principal.systemRole}]`,
    `  Workspace:   ${wsId}${activeWs ? ` (${activeWs.name})${activeWs.role ? ` [role: ${activeWs.role}]` : ""}` : ""} (${wss.length} accessible)`,
    !isPw && me && `  Scopes:      ${scopesStr(me.principal.scopes)}`,
    !isPw && me && `  Allowed KBs: ${kbsStr(me.principal.allowedKbIds)}`,
    `  Health:      ${health.status}${health.version ? ` (v${health.version})` : ""}${health.storageMode ? ` [${health.storageMode}]` : ""}`,
  );
}
export async function whoamiCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(argv, "json:b help:b:h", WHOAMI_USAGE);
  if (!p) return;
  const { config, client } = await createClient();
  const me = await client.getAuthMe();
  const activeWs = findWs(me.workspaces, config.workspaceId) ?? null;
  if (p.booleans.json)
    return A.printJson({
      serverUrl: config.serverUrl,
      activeWorkspaceId: config.workspaceId,
      activeWorkspace: wsSummary(activeWs),
      principal: me.principal,
      user: me.user,
      workspaces: me.workspaces,
    });
  A.outLines(
    `Server:       ${config.serverUrl}`,
    `Identity:     ${actorStr(me)}`,
    `Auth Kind:    ${me.principal.kind}`,
    `System Role:  ${me.principal.systemRole}`,
    me.principal.apiKeyId && `API Key ID:   ${me.principal.apiKeyId}`,
    `Workspace:    ${config.workspaceId}${activeWs ? ` (${activeWs.name}) [role: ${activeWs.role}]` : " (not in accessible workspaces)"}`,
    `Scopes:       ${scopesStr(me.principal.scopes)}`,
    `Allowed KBs:  ${kbsStr(me.principal.allowedKbIds)}`,
    activeWs && `Permissions:  ${activeWs.permissions.join(", ")}`,
  );
  if (me.workspaces.length)
    A.out(
      `\nWorkspaces:\n${A.formatTable(
        "|ID|SLUG|NAME|ROLE",
        me.workspaces.map((w) => [
          w.id === config.workspaceId || w.slug === config.workspaceId
            ? "*"
            : "",
          w.id,
          w.slug,
          w.name,
          w.role,
        ]),
      )}`,
    );
}
export async function logoutCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(argv, "json:b help:b:h", LOGOUT_USAGE);
  if (!p) return;
  const stored = await CFG.readStoredConfig();
  const serverRevoked = stored
    ? await new OkfKbClient(stored)
        .p<{ ok: boolean }>("/api/v1/auth/logout", undefined, {})
        .then(
          (r) => r.ok,
          () => false,
        )
    : false;
  const res = await CFG.removeStoredConfig();
  if (p.booleans.json)
    return A.printJson({
      configPath: res.path,
      removed: res.removed,
      serverRevoked,
    });
  A.out(
    res.removed
      ? `Logged out${serverRevoked ? " (server session revoked)" : ""} and removed ${res.path}`
      : `No stored credentials found at ${res.path}`,
  );
}
export async function statusCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(argv, "json:b help:b:h", STATUS_USAGE);
  if (!p) return;
  const configPath = CFG.getConfigPath();
  const [stored, config] = await Promise.all([
    CFG.readStoredConfig(),
    CFG.loadConfig(),
  ]);
  const client = new OkfKbClient(config);
  let health: HealthResponse | null = null;
  let healthError: string | undefined;
  try {
    health = await client.health();
  } catch (e) {
    healthError = errMsg(e);
  }
  let me: AuthMeResponse | null = null;
  let wsName: string | undefined;
  let wsRole: string | undefined;
  let kbName: string | undefined;
  let kbPages: number | undefined;
  if (health) {
    me = await client.getAuthMe().catch(() => null);
    const mw = me
      ? findWs(me.workspaces, config.workspaceId)
      : findWs(
          await client.listWorkspaces().catch(() => []),
          config.workspaceId,
        );
    wsName = mw?.name;
    wsRole =
      mw && "role" in mw && typeof mw.role === "string" ? mw.role : undefined;
    if (config.defaultKbId) {
      const mk = (
        await client.listKbs(config.workspaceId).catch(() => [])
      ).find((k) => k.id === config.defaultKbId);
      [kbName, kbPages] = [mk?.name, mk?.pageCount];
    }
  }
  if (p.booleans.json) {
    A.printJson({
      configPath,
      configFileExists: stored !== null,
      config: CFG.maskConfig(config, true),
      health,
      healthError,
      identity: me && {
        kind: me.principal.kind,
        systemRole: me.principal.systemRole,
        user: me.user,
        apiKeyId: me.principal.apiKeyId ?? null,
        scopes: me.principal.scopes ?? null,
        allowedKbIds: me.principal.allowedKbIds ?? null,
      },
      activeWorkspaceName: wsName ?? null,
      activeWorkspaceRole: wsRole ?? null,
      activeKbName: kbName ?? null,
      activeKbPages: kbPages ?? null,
    });
  } else {
    A.outLines(
      `Config:      ${configPath}${stored ? "" : " (defaults, not saved)"}`,
      `Server:      ${config.serverUrl}`,
      `Auth:        ${config.authType ?? "api_key"} (${A.maskSecret(config.apiKey)})`,
      me &&
        `Identity:    ${actorStr(me)} [${me.principal.kind}, ${me.principal.systemRole}]`,
      `Health:      ${health ? `${health.status}${health.version ? ` (v${health.version})` : ""}${health.runtime ? ` runtime=${health.runtime}` : ""}${health.storageMode ? ` storage=${health.storageMode}` : ""}` : `unreachable (${healthError ?? "unknown error"})`}`,
      `Workspace:   ${config.workspaceId}${wsName ? ` (${wsName})` : ""}${wsRole ? ` [role: ${wsRole}]` : ""}`,
      `Default KB:  ${config.defaultKbId ? `${config.defaultKbId}${kbName ? ` (${kbName})` : ""}${kbPages !== undefined ? ` [${kbPages} pages]` : ""}` : "(none)"}`,
    );
  }
  if (!health) process.exitCode = 1;
}
