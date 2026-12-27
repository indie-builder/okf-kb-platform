import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CliError } from "./args.js";

export const CliConfigSchema = z.object({
  serverUrl: z.string().min(1),
  apiKey: z.string().min(1),
  workspaceId: z.string().min(1),
  defaultKbId: z.string().min(1).optional(),
});

export type CliConfig = z.infer<typeof CliConfigSchema>;

export const DEFAULT_CLI_CONFIG: CliConfig = {
  serverUrl: "http://localhost:3100",
  apiKey: "okf_dev_local_key",
  workspaceId: "ws-default",
};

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

  const parsed = CliConfigSchema.safeParse(json);
  if (!parsed.success) {
    throw new CliError(
      `Invalid config in ${configPath}: ${parsed.error.issues.map((item) => item.message).join("; ")}`,
    );
  }

  return {
    ...parsed.data,
    serverUrl: normalizeServerUrl(parsed.data.serverUrl),
  };
}

export async function loadConfig(): Promise<CliConfig> {
  const stored = await readStoredConfig();
  const base = stored ?? DEFAULT_CLI_CONFIG;
  const serverUrl = process.env.OKFKB_SERVER_URL?.trim()
    ? normalizeServerUrl(process.env.OKFKB_SERVER_URL)
    : base.serverUrl;
  const apiKey = process.env.OKFKB_API_KEY?.trim() || base.apiKey;
  const workspaceId =
    process.env.OKFKB_WORKSPACE_ID?.trim() || base.workspaceId;
  const envKb = process.env.OKFKB_KB_ID?.trim();
  const defaultKbId = envKb || base.defaultKbId;

  return {
    serverUrl,
    apiKey,
    workspaceId,
    ...(defaultKbId ? { defaultKbId } : {}),
  };
}

export async function saveConfig(config: CliConfig): Promise<string> {
  const normalized: CliConfig = {
    serverUrl: normalizeServerUrl(config.serverUrl),
    apiKey: config.apiKey.trim(),
    workspaceId: config.workspaceId.trim(),
    ...(config.defaultKbId?.trim()
      ? { defaultKbId: config.defaultKbId.trim() }
      : {}),
  };
  const validated = CliConfigSchema.parse(normalized);
  const configDir = getConfigDir();
  const configPath = getConfigPath();
  await mkdir(configDir, { recursive: true });
  await writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return configPath;
}

export async function updateConfig(
  patch: Partial<Omit<CliConfig, "defaultKbId">> & {
    defaultKbId?: string | null;
  },
): Promise<{ config: CliConfig; path: string }> {
  const current = (await readStoredConfig()) ?? DEFAULT_CLI_CONFIG;
  const nextKb =
    patch.defaultKbId === null
      ? undefined
      : (patch.defaultKbId ?? current.defaultKbId);
  const next: CliConfig = {
    serverUrl: patch.serverUrl ?? current.serverUrl,
    apiKey: patch.apiKey ?? current.apiKey,
    workspaceId: patch.workspaceId ?? current.workspaceId,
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
