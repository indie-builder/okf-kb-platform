import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isMissing } from "@okf-kb/okf-core";
import { z } from "zod";
import { CliError, maskSecret, parseJson } from "./args.js";
export type CliAuthType = "session" | "api_key";
const s1 = z.string().min(1);
const StoredSc = z
  .object({
    serverUrl: s1,
    authType: z.enum(["session", "api_key"]).optional(),
    token: s1.optional(),
    apiKey: s1.optional(),
    workspaceId: s1,
    defaultKbId: s1.optional(),
  })
  .refine((d) => Boolean(d.token?.trim() || d.apiKey?.trim()), {
    message: "Either token or apiKey is required",
  });
export type CliConfig = {
  serverUrl: string;
  authType?: CliAuthType;
  apiKey: string;
  workspaceId: string;
  defaultKbId?: string;
};
export type CliConfigSaveInput = Omit<CliConfig, "apiKey"> & {
  token?: string;
  apiKey?: string;
};
export const DEFAULT_CLI_CONFIG: CliConfig = {
  serverUrl: "http://localhost:3100",
  authType: "api_key",
  apiKey: "okf_dev_local_key",
  workspaceId: "ws-default",
};
const inferAuth = (cred: string, exp?: CliAuthType): CliAuthType =>
  exp ?? (cred.startsWith("okf_ses_") ? "session" : "api_key");
const cfgDir = () => {
  const o = process.env.OKFKB_CONFIG_DIR?.trim();
  return o ? path.resolve(o) : path.join(os.homedir(), ".okfkb");
};
export const getConfigPath = () => path.join(cfgDir(), "config.json");
export const maskConfig = (c: CliConfig, nullKb = false) => {
  const authType = c.authType ?? "api_key";
  return {
    serverUrl: c.serverUrl,
    authType,
    ...(authType === "session"
      ? { token: maskSecret(c.apiKey) }
      : { apiKey: maskSecret(c.apiKey) }),
    workspaceId: c.workspaceId,
    defaultKbId: nullKb ? (c.defaultKbId ?? null) : c.defaultKbId,
  };
};
export function normalizeServerUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new CliError(`Invalid server URL: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new CliError(`Server URL must use http or https: ${raw}`);
  return u.toString().replace(/\/+$/u, "");
}
export async function readStoredConfig(): Promise<CliConfig | null> {
  const cp = getConfigPath();
  const raw = await readFile(cp, "utf8").catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
  if (raw === null) return null;
  const p = StoredSc.safeParse(
    parseJson(raw, `Invalid JSON in config file: ${cp}`),
  );
  if (!p.success)
    throw new CliError(
      `Invalid config in ${cp}: ${p.error.issues.map((i) => i.message).join("; ")}`,
    );
  const apiKey = (p.data.token?.trim() || p.data.apiKey?.trim() || "").trim();
  return {
    serverUrl: normalizeServerUrl(p.data.serverUrl),
    authType: inferAuth(apiKey, p.data.authType),
    apiKey,
    workspaceId: p.data.workspaceId.trim(),
    defaultKbId: p.data.defaultKbId?.trim() || undefined,
  };
}
export async function loadConfig(): Promise<CliConfig> {
  const base = (await readStoredConfig()) ?? DEFAULT_CLI_CONFIG;
  const envUrl = process.env.OKFKB_SERVER_URL?.trim();
  const envCred =
    process.env.OKFKB_API_KEY?.trim() || process.env.OKFKB_TOKEN?.trim();
  const apiKey = envCred || base.apiKey;
  return {
    serverUrl: envUrl ? normalizeServerUrl(envUrl) : base.serverUrl,
    authType: inferAuth(apiKey, envCred ? undefined : base.authType),
    apiKey,
    workspaceId: process.env.OKFKB_WORKSPACE_ID?.trim() || base.workspaceId,
    defaultKbId: process.env.OKFKB_KB_ID?.trim() || base.defaultKbId,
  };
}
export async function saveConfig(cfg: CliConfigSaveInput): Promise<string> {
  const cred = (cfg.token?.trim() || cfg.apiKey?.trim() || "").trim();
  if (!cred) throw new CliError("Missing authentication token or API key.");
  const authType = inferAuth(cred, cfg.authType);
  const workspaceId = cfg.workspaceId.trim();
  if (!workspaceId) throw new CliError("Workspace ID is required.");
  const data = {
    serverUrl: normalizeServerUrl(cfg.serverUrl),
    authType,
    ...(authType === "session" ? { token: cred } : { apiKey: cred }),
    workspaceId,
    defaultKbId: cfg.defaultKbId?.trim() || undefined,
  };
  const cp = getConfigPath();
  await mkdir(cfgDir(), { recursive: true, mode: 0o700 });
  await writeFile(cp, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(cp, 0o600);
  return cp;
}
export async function updateConfig(
  patch: Partial<Omit<CliConfigSaveInput, "defaultKbId">> & {
    defaultKbId?: string | null;
  },
) {
  const cur = (await readStoredConfig()) ?? DEFAULT_CLI_CONFIG;
  const apiKey = (
    patch.token?.trim() ||
    patch.apiKey?.trim() ||
    cur.apiKey
  ).trim();
  const config: CliConfig = {
    serverUrl: patch.serverUrl
      ? normalizeServerUrl(patch.serverUrl)
      : cur.serverUrl,
    authType: inferAuth(
      apiKey,
      patch.authType ??
        (patch.token ? "session" : patch.apiKey ? undefined : cur.authType),
    ),
    apiKey,
    workspaceId: (patch.workspaceId ?? cur.workspaceId).trim(),
    defaultKbId:
      patch.defaultKbId === null
        ? undefined
        : (patch.defaultKbId ?? cur.defaultKbId),
  };
  return { config, path: await saveConfig(config) };
}
export async function removeStoredConfig() {
  const cp = getConfigPath();
  const removed = await unlink(cp).then(
    () => true,
    (e: unknown) => {
      if (isMissing(e)) return false;
      throw e;
    },
  );
  return { path: cp, removed };
}
export function resolveKbId(
  explicitKbId: string | undefined,
  config: CliConfig,
): string {
  const kbId = explicitKbId?.trim() || config.defaultKbId?.trim();
  if (!kbId)
    throw new CliError(
      "No knowledge base specified. Pass --kb <kbId> or run `okfkb kb use <kbId>`.",
    );
  return kbId;
}
