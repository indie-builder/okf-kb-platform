import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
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
  truncated?: boolean;
  totalDiscovered?: number;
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

const MAX_REDIRECTS = 5;

function isPrivateNetworkFetchAllowed(): boolean {
  const raw = process.env.ALLOW_PRIVATE_NETWORK_FETCH?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return process.env.NODE_ENV?.trim().toLowerCase() === "test";
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6(raw: string): number[] | null {
  const lower = raw.toLowerCase();
  const mappedDotted = /^(.*):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/u.exec(
    lower,
  );
  let normalized = lower;
  if (mappedDotted) {
    const octets = mappedDotted[2]!.split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${mappedDotted[1]}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const groups = segment.split(":");
    const parsed: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
      parsed.push(Number.parseInt(group, 16));
    }
    return parsed;
  };

  const left = parseGroups(doubleColonParts[0] ?? "");
  if (!left) return null;
  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseGroups(doubleColonParts[1] ?? "");
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function isBlockedIpv6(raw: string): boolean {
  const clean = raw.split("%")[0] ?? raw;
  const groups = expandIpv6(clean);
  if (!groups) return true;

  const allZero = groups.every((g) => g === 0);
  if (allZero) return true;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;

  const isIpv4Mapped =
    groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  const isIpv4Compatible =
    groups.slice(0, 6).every((g) => g === 0) &&
    (groups[6] !== 0 || groups[7]! > 1);
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((g) => g === 0);
  if (isIpv4Mapped || isIpv4Compatible || isNat64) {
    const hi = groups[6]!;
    const lo = groups[7]!;
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(ipv4);
  }

  const first = groups[0]!;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

function isBlockedIpAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true;
}

export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid outbound URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported protocol "${parsed.protocol}" for outbound request.`,
    );
  }
  if (isPrivateNetworkFetchAllowed()) {
    return parsed;
  }

  const host = parsed.hostname
    .replace(/^\[/u, "")
    .replace(/\]$/u, "")
    .toLowerCase();
  if (!host) {
    throw new Error(`Outbound URL is missing a hostname: ${rawUrl}`);
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    throw new Error(
      `Blocked outbound request to private/local hostname "${host}".`,
    );
  }

  if (isIP(host) !== 0) {
    if (isBlockedIpAddress(host)) {
      throw new Error(
        `Blocked outbound request to private or restricted IP "${host}".`,
      );
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(
      `Failed to resolve hostname "${host}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (resolved.length === 0) {
    throw new Error(`Hostname "${host}" did not resolve to any IP address.`);
  }
  for (const entry of resolved) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error(
        `Blocked outbound request to "${host}" resolving to private or restricted IP "${entry.address}".`,
      );
    }
  }
  return parsed;
}

export async function safeFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<Response> {
  let currentUrl = await assertSafeOutboundUrl(url);
  let currentHeaders = new Headers(init.headers);
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetch(currentUrl.toString(), {
      ...init,
      headers: currentHeaders,
      redirect: "manual",
      signal,
    });

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get("location");
      if (!location) return response;
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`Too many redirects fetching ${url}`);
      }
      const nextUrl = await assertSafeOutboundUrl(
        new URL(location, currentUrl).toString(),
      );
      if (nextUrl.origin !== currentUrl.origin) {
        const stripped = new Headers(currentHeaders);
        stripped.delete("authorization");
        stripped.delete("private-token");
        stripped.delete("cookie");
        currentHeaders = stripped;
      }
      currentUrl = nextUrl;
      continue;
    }

    return response;
  }

  throw new Error(`Too many redirects fetching ${url}`);
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]!, current);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<{ status: number; headers: Headers; data: T }> {
  const response = await safeFetch(url, init, timeoutMs);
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
  const response = await safeFetch(url, init, timeoutMs);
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
