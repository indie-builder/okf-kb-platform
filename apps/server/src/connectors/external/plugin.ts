import path from "node:path";
import {
  type ConnectorPluginManifest,
  ConnectorPluginManifestSchema,
  type ExternalResourceItem,
  type SyncConnectionConfigSummary,
  type SyncMode,
  type TestSyncConnectionResponse,
} from "@okf-kb/shared";
import type { Logger } from "../../lib/logger.js";

export interface ExternalSyncItem {
  externalUri: string;
  filename: string;
  title: string;
  content: string;
  contentHash: string;
  sourceVersion?: string;
  mimeType?: string;
  metadata: Record<string, unknown>;
}

export interface ExternalFetchResult {
  added: ExternalSyncItem[];
  updated: ExternalSyncItem[];
  deleted: string[];
  skipped: number;
  nextCursor: Record<string, unknown> | null;
}

export interface ConnectorPlugin<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly manifest: ConnectorPluginManifest;
  validateConfig(raw: Record<string, unknown>): TConfig;
  validateDiscoveryConfig?(raw: Record<string, unknown>): TConfig;
  maskConfig(config: TConfig): SyncConnectionConfigSummary;
  testConnection(config: TConfig): Promise<TestSyncConnectionResponse>;
  listResources(
    config: TConfig,
    parentId?: string,
  ): Promise<ExternalResourceItem[]>;
  fetchChanges(
    config: TConfig,
    cursor: Record<string, unknown> | null,
    syncMode: SyncMode,
  ): Promise<ExternalFetchResult>;
}

export const DEFAULT_TEXT_EXTENSIONS = [
  ".md",
  ".mdx",
  ".txt",
  ".rst",
  ".adoc",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".sql",
  ".sh",
  ".html",
  ".csv",
] as const;

export function hashContent(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizePathPrefixes(prefixes?: readonly string[]): string[] {
  if (!prefixes || prefixes.length === 0) return [];
  return prefixes
    .map((prefix) => prefix.trim().replace(/^\/+/u, "").replace(/\/+$/u, ""))
    .filter(Boolean);
}

export function normalizeExtensions(
  extensions?: readonly string[],
): Set<string> {
  const source =
    extensions && extensions.length > 0 ? extensions : DEFAULT_TEXT_EXTENSIONS;
  return new Set(
    source
      .map((ext) => ext.trim().toLowerCase())
      .filter(Boolean)
      .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`)),
  );
}

export function shouldIncludeFilePath(
  filePath: string,
  pathPrefixes: readonly string[],
  extensions: ReadonlySet<string>,
): boolean {
  const clean = filePath.replace(/^\/+/u, "");
  if (!clean) return false;
  if (
    clean.startsWith(".git/") ||
    clean.includes("/.git/") ||
    clean.includes("node_modules/")
  ) {
    return false;
  }
  if (pathPrefixes.length > 0) {
    const matchedPrefix = pathPrefixes.some(
      (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
    );
    if (!matchedPrefix) return false;
  }
  if (extensions.size > 0) {
    const ext = path.posix.extname(clean).toLowerCase();
    if (!ext || !extensions.has(ext)) return false;
  }
  return true;
}

export function normalizeBaseUrl(raw: string | undefined, fallback: string) {
  const value = (raw ?? "").trim() || fallback;
  const withScheme = value.includes("://") ? value : `https://${value}`;
  return withScheme.replace(/\/+$/u, "");
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<{ status: number; headers: Headers; data: T }> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `HTTP ${response.status} from ${url}${detail ? `: ${detail.slice(0, 240)}` : ""}`,
    );
  }
  const data = (await response.json()) as T;
  return { status: response.status, headers: response.headers, data };
}

export async function fetchText(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<{ status: number; headers: Headers; text: string }> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `HTTP ${response.status} from ${url}${detail ? `: ${detail.slice(0, 240)}` : ""}`,
    );
  }
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

function isConnectorPlugin(value: unknown): value is ConnectorPlugin {
  if (!isRecord(value)) return false;
  return (
    isRecord(value.manifest) &&
    typeof value.validateConfig === "function" &&
    typeof value.maskConfig === "function" &&
    typeof value.testConnection === "function" &&
    typeof value.listResources === "function" &&
    typeof value.fetchChanges === "function"
  );
}

export class ConnectorPluginRegistry {
  private readonly plugins = new Map<string, ConnectorPlugin>();

  register<TConfig extends Record<string, unknown>>(
    plugin: ConnectorPlugin<TConfig>,
  ): void {
    const manifest = ConnectorPluginManifestSchema.parse(plugin.manifest);
    this.plugins.set(
      manifest.id,
      plugin as unknown as ConnectorPlugin<Record<string, unknown>>,
    );
  }

  get(type: string): ConnectorPlugin | undefined {
    return this.plugins.get(type);
  }

  has(type: string): boolean {
    return this.plugins.has(type);
  }

  listManifests(): ConnectorPluginManifest[] {
    return Array.from(this.plugins.values()).map((plugin) => plugin.manifest);
  }

  async loadExternalPluginModules(
    specifiers: readonly string[],
    logger?: Logger,
  ): Promise<string[]> {
    const loaded: string[] = [];
    for (const rawSpec of specifiers) {
      const specifier = rawSpec.trim();
      if (!specifier) continue;
      try {
        const resolved =
          specifier.startsWith(".") || specifier.startsWith("/")
            ? path.resolve(specifier)
            : specifier;
        const mod = (await import(resolved)) as Record<string, unknown>;
        const before = this.plugins.size;

        if (typeof mod.register === "function") {
          await Promise.resolve(
            (mod.register as (registry: ConnectorPluginRegistry) => unknown)(
              this,
            ),
          );
        }
        const candidates: unknown[] = [
          mod.default,
          mod.plugin,
          ...(Array.isArray(mod.plugins) ? mod.plugins : []),
          ...(Array.isArray(mod.default) ? mod.default : []),
        ];
        for (const candidate of candidates) {
          if (isConnectorPlugin(candidate)) {
            this.register(candidate);
          }
        }
        if (this.plugins.size > before) {
          loaded.push(specifier);
          logger?.info("connector_plugin_module_loaded", {
            specifier,
            registeredCount: this.plugins.size - before,
          });
        } else {
          logger?.warn("connector_plugin_module_empty", { specifier });
        }
      } catch (error) {
        logger?.error("connector_plugin_module_load_failed", {
          specifier,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return loaded;
  }
}
