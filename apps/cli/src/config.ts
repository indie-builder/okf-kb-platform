import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CliError } from "./args.js";

export const CliAuthTypeSchema = z.enum(["session", "api_key"]);
export type CliAuthType = z.infer<typeof CliAuthTypeSchema>;

const StoredCliConfigSchema = z
  .object({
    serverUrl: z.string().min(1),
    authType: CliAuthTypeSchema.optional(),
    token: z.string().min(1).optional(),
    apiKey: z.string().min(1).optional(),
    workspaceId: z.string().min(1),
    defaultKbId: z.string().min(1).optional(),
  })
  .refine((data) => Boolean(data.token?.trim() || data.apiKey?.trim()), {
    message: "Either token or apiKey is required",
  });

export const CliConfigSchema = z.object({
  serverUrl: z.string().min(1),
  authType: CliAuthTypeSchema.optional(),
  apiKey: z.string().min(1),
  workspaceId: z.string().min(1),
  defaultKbId: z.string().min(1).optional(),
});

export type CliConfig = z.infer<typeof CliConfigSchema>;

export interface CliConfigSaveInput {
  serverUrl: string;
  authType?: CliAuthType;
  token?: string;
  apiKey?: string;
  workspaceId: string;
  defaultKbId?: string;
}

export const DEFAULT_CLI_CONFIG: CliConfig = {
  serverUrl: "http://localhost:3100",
  authType: "api_key",
  apiKey: "okf_dev_local_key",
  workspaceId: "ws-default",
};

export function inferAuthType(
  credential: string,
  explicit?: CliAuthType,
): CliAuthType {
  if (explicit) return explicit;
  return credential.startsWith("okf_ses_") ? "session" : "api_key";
}

export function getConfigDir(): string {
  const override = process.env.OKFKB_CONFIG_DIR?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".okfkb");
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), "config.json");
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CliError(`Invalid server URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliError(`Server URL must use http or https: ${raw}`);
  }
  return parsed.toString().replace(/\/+$/u, "");
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export async function readStoredConfig(): Promise<CliConfig | null> {
  const configPath = getConfigPath();
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new CliError(`Invalid JSON in config file: ${configPath}`);
  }

  const parsed = StoredCliConfigSchema.safeParse(json);
  if (!parsed.success) {
    throw new CliError(
      `Invalid config in ${configPath}: ${parsed.error.issues.map((item) => item.message).join("; ")}`,
    );
  }

  const credential = (
    parsed.data.token?.trim() ||
    parsed.data.apiKey?.trim() ||
    ""
  ).trim();
  const authType = inferAuthType(credential, parsed.data.authType);

  return {
    serverUrl: normalizeServerUrl(parsed.data.serverUrl),
    authType,
    apiKey: credential,
    workspaceId: parsed.data.workspaceId.trim(),
    ...(parsed.data.defaultKbId?.trim()
      ? { defaultKbId: parsed.data.defaultKbId.trim() }
      : {}),
  };
}

export async function loadConfig(): Promise<CliConfig> {
  const stored = await readStoredConfig();
  const base = stored ?? DEFAULT_CLI_CONFIG;
  const serverUrl = process.env.OKFKB_SERVER_URL?.trim()
    ? normalizeServerUrl(process.env.OKFKB_SERVER_URL)
    : base.serverUrl;
  const envToken = process.env.OKFKB_TOKEN?.trim();
  const envApiKey = process.env.OKFKB_API_KEY?.trim();
  const apiKey = envApiKey || envToken || base.apiKey;
  const authType =
    envApiKey || envToken
      ? inferAuthType(apiKey)
      : inferAuthType(apiKey, base.authType);
  const workspaceId =
    process.env.OKFKB_WORKSPACE_ID?.trim() || base.workspaceId;
  const envKb = process.env.OKFKB_KB_ID?.trim();
  const defaultKbId = envKb || base.defaultKbId;

  return {
    serverUrl,
    authType,
    apiKey,
    workspaceId,
    ...(defaultKbId ? { defaultKbId } : {}),
  };
}

export async function saveConfig(config: CliConfigSaveInput): Promise<string> {
  const credential = (
    config.token?.trim() ||
    config.apiKey?.trim() ||
    ""
  ).trim();
  if (!credential) {
    throw new CliError("Missing authentication token or API key.");
  }
  const authType = inferAuthType(credential, config.authType);
  const serverUrl = normalizeServerUrl(config.serverUrl);
  const workspaceId = config.workspaceId.trim();
  const defaultKbId = config.defaultKbId?.trim() || undefined;

  CliConfigSchema.parse({
    serverUrl,
    authType,
    apiKey: credential,
    workspaceId,
    ...(defaultKbId ? { defaultKbId } : {}),
  });

  const persisted = {
    serverUrl,
    authType,
    ...(authType === "session"
      ? { token: credential }
      : { apiKey: credential }),
    workspaceId,
    ...(defaultKbId ? { defaultKbId } : {}),
  };

  const configDir = getConfigDir();
  const configPath = getConfigPath();
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(configPath, `${JSON.stringify(persisted, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(configPath, 0o600);
  return configPath;
}

export async function updateConfig(
  patch: Partial<Omit<CliConfigSaveInput, "defaultKbId">> & {
    defaultKbId?: string | null;
  },
): Promise<{ config: CliConfig; path: string }> {
  const current = (await readStoredConfig()) ?? DEFAULT_CLI_CONFIG;
  const nextKb =
    patch.defaultKbId === null
      ? undefined
      : (patch.defaultKbId ?? current.defaultKbId);
  const nextCredential = (
    patch.token?.trim() ||
    patch.apiKey?.trim() ||
    current.apiKey
  ).trim();
  const nextAuthType = inferAuthType(
    nextCredential,
    patch.authType ??
      (patch.token ? "session" : patch.apiKey ? undefined : current.authType),
  );
  const next: CliConfig = {
    serverUrl: patch.serverUrl
      ? normalizeServerUrl(patch.serverUrl)
      : current.serverUrl,
    authType: nextAuthType,
    apiKey: nextCredential,
    workspaceId: (patch.workspaceId ?? current.workspaceId).trim(),
    ...(nextKb ? { defaultKbId: nextKb } : {}),
  };
  const configPath = await saveConfig(next);
  return { config: next, path: configPath };
}

export async function removeStoredConfig(): Promise<{
  path: string;
  removed: boolean;
}> {
  const configPath = getConfigPath();
  try {
    await unlink(configPath);
    return { path: configPath, removed: true };
  } catch (error) {
    if (isEnoent(error)) {
      return { path: configPath, removed: false };
    }
    throw error;
  }
}

export function resolveKbId(
  explicitKbId: string | undefined,
  config: CliConfig,
): string {
  const kbId = explicitKbId?.trim() || config.defaultKbId?.trim();
  if (!kbId) {
    throw new CliError(
      "No knowledge base specified. Pass --kb <kbId> or run `okfkb kb use <kbId>`.",
    );
  }
  return kbId;
}
