import path from "node:path";
import {
  type ConnectorPluginManifest,
  type ExternalResourceItem,
  type GitLabSyncConfig,
  GitLabSyncConfigSchema,
  type SyncConnectionConfigSummary,
  type SyncMode,
  type TestSyncConnectionResponse,
} from "@okf-kb/shared";
import {
  type ConnectorPlugin,
  type ExternalFetchResult,
  type ExternalSyncItem,
  fetchJson,
  hashContent,
  isRecord,
  mapWithConcurrency,
  normalizeBaseUrl,
  normalizeExtensions,
  normalizePathPrefixes,
  safeFetch,
  shouldIncludeFilePath,
} from "./plugin.js";

const DEFAULT_GITLAB_URL = "https://gitlab.com";
const MAX_FILES_PER_SYNC = 200;
const MAX_PAGINATION_PAGES = 100;
const FETCH_CONCURRENCY = 6;

interface GitLabProjectInfo {
  id?: number;
  name?: string;
  path_with_namespace?: string;
  default_branch?: string;
  web_url?: string;
  last_activity_at?: string;
}

interface GitLabUserInfo {
  username?: string;
  name?: string;
}

export interface ParsedGitLabRepoUrl {
  baseUrl: string;
  projectId: string;
  branch?: string;
  pathPrefixes?: string[];
}

export function parseGitLabRepoUrl(rawUrl: string): ParsedGitLabRepoUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const baseUrl = parsed.origin;
  const decodedPath = parsed.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment))
    .join("/")
    .replace(/^\/+|\/+$/gu, "");

  if (!decodedPath) return null;

  const markerIdx = decodedPath.indexOf("/-/");
  const projectRaw =
    markerIdx >= 0 ? decodedPath.slice(0, markerIdx) : decodedPath;
  const projectId = projectRaw
    .replace(/\.git$/iu, "")
    .replace(/^\/+|\/+$/gu, "");
  if (!projectId || !projectId.includes("/")) return null;

  let branch: string | undefined;
  let pathPrefixes: string[] | undefined;

  if (markerIdx >= 0) {
    const rest = decodedPath
      .slice(markerIdx + 3)
      .split("/")
      .filter(Boolean);
    if (rest[0] === "tree" && rest[1]) {
      branch = rest[1];
      const subPath = rest
        .slice(2)
        .join("/")
        .replace(/^\/+|\/+$/gu, "");
      if (subPath) {
        pathPrefixes = [subPath];
      }
    }
  }

  return {
    baseUrl,
    projectId,
    ...(branch ? { branch } : {}),
    ...(pathPrefixes ? { pathPrefixes } : {}),
  };
}

function normalizeGitLabRawConfig(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw };
  for (const key of [
    "baseUrl",
    "branch",
    "repoUrl",
    "token",
    "webhookSecret",
  ]) {
    if (typeof normalized[key] === "string") {
      const trimmed = normalized[key].trim();
      if (trimmed) {
        normalized[key] = trimmed;
      } else {
        delete normalized[key];
      }
    }
  }
  if (typeof normalized.projectId === "string") {
    const trimmed = normalized.projectId.trim();
    if (trimmed) {
      normalized.projectId = trimmed;
    } else {
      delete normalized.projectId;
    }
  }

  if (typeof normalized.repoUrl === "string") {
    const parsedUrl = parseGitLabRepoUrl(normalized.repoUrl);
    if (!parsedUrl) {
      throw new Error(
        `Invalid GitLab repository URL: "${normalized.repoUrl}".`,
      );
    }
    if (!normalized.baseUrl) normalized.baseUrl = parsedUrl.baseUrl;
    if (normalized.projectId === undefined) {
      normalized.projectId = parsedUrl.projectId;
    }
    if (!normalized.branch && parsedUrl.branch) {
      normalized.branch = parsedUrl.branch;
    }
    const existingPrefixes = Array.isArray(normalized.pathPrefixes)
      ? normalized.pathPrefixes
      : [];
    if (existingPrefixes.length === 0 && parsedUrl.pathPrefixes) {
      normalized.pathPrefixes = parsedUrl.pathPrefixes;
    }
  }

  return normalized;
}

interface GitLabBranchInfo {
  name?: string;
  commit?: { id?: string };
}

interface GitLabTreeEntry {
  id?: string;
  name?: string;
  type?: string;
  path?: string;
}

interface GitLabCompareResponse {
  compare_timeout?: boolean;
  compare_same_ref?: boolean;
  diffs?: Array<{
    old_path?: string;
    new_path?: string;
    new_file?: boolean;
    deleted_file?: boolean;
    renamed_file?: boolean;
  }>;
}

interface GitLabFileDetail {
  encoding?: string;
  content?: string;
}

const GITLAB_MANIFEST: ConnectorPluginManifest = {
  id: "gitlab",
  name: "GitLab",
  description:
    "Sync documentation and source files from GitLab.com or self-hosted private GitLab repositories.",
  category: "git",
  uriScheme: "gitlab",
  capabilities: {
    incremental: true,
    browse: true,
    deletions: true,
    webhook: true,
  },
  configFields: [
    {
      key: "repoUrl",
      label: "仓库链接",
      type: "url",
      required: false,
      group: "auth",
      placeholder: "https://gitlab.com/group/project",
    },
    {
      key: "token",
      label: "Private Access Token",
      type: "secret",
      required: false,
      group: "auth",
      placeholder: "glpat-...",
      helpText: "Sent via PRIVATE-TOKEN header with read_repository scope.",
    },
    {
      key: "projectId",
      label: "Project ID or Path",
      type: "text",
      required: true,
      group: "scope",
      placeholder: "group/subgroup/project or 12345",
    },
    {
      key: "branch",
      label: "Branch",
      type: "text",
      required: false,
      group: "scope",
      placeholder: "main",
    },
    {
      key: "baseUrl",
      label: "GitLab Instance URL",
      type: "url",
      required: false,
      group: "advanced",
      placeholder: DEFAULT_GITLAB_URL,
      defaultValue: DEFAULT_GITLAB_URL,
      helpText: "Supports gitlab.com or self-hosted private GitLab hosts.",
    },
    {
      key: "pathPrefixes",
      label: "Path Prefixes",
      type: "string-list",
      required: false,
      group: "advanced",
      placeholder: "docs, architecture",
    },
    {
      key: "includeExtensions",
      label: "File Extensions",
      type: "string-list",
      required: false,
      group: "advanced",
      placeholder: ".md, .mdx, .go, .ts",
    },
    {
      key: "webhookSecret",
      label: "Webhook Secret Token",
      type: "secret",
      required: false,
      group: "advanced",
      placeholder: "glwh_...",
      helpText:
        "Secret token verified against X-Gitlab-Token on push webhooks.",
    },
  ],
};

function resolveGitLabApiBase(baseUrl?: string): {
  host: string;
  apiBase: string;
} {
  const normalized = normalizeBaseUrl(baseUrl, DEFAULT_GITLAB_URL);
  const parsed = new URL(normalized);
  const apiBase = normalized.endsWith("/api/v4")
    ? normalized
    : `${normalized}/api/v4`;
  return { host: parsed.host, apiBase };
}

function encodeGitLabProjectId(projectId: string | number): string {
  const raw = String(projectId).trim();
  if (/^\d+$/u.test(raw)) return raw;
  const decoded = raw.includes("%")
    ? (() => {
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      })()
    : raw;
  return decoded
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("%2F");
}

function encodeGitLabFilePath(filePath: string): string {
  const bytes = Buffer.from(filePath.replace(/^\/+/u, ""), "utf8");
  let out = "";
  for (const byte of bytes) {
    const isSafe =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x5f;
    if (isSafe) {
      out += String.fromCharCode(byte);
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

function buildHeaders(token?: string): Record<string, string> {
  return {
    Accept: "application/json",
    ...(token?.trim() ? { "PRIVATE-TOKEN": token.trim() } : {}),
  };
}

function buildGitLabUri(
  host: string,
  projectId: string | number,
  branch: string,
  filePath: string,
): string {
  return `gitlab://${host}/${String(projectId).trim()}@${branch}/${filePath.replace(/^\/+/u, "")}`;
}

async function listGitLabTree(
  apiBase: string,
  encodedProject: string,
  ref: string,
  options: { recursive?: boolean; dirPath?: string; token?: string },
): Promise<GitLabTreeEntry[]> {
  const all: GitLabTreeEntry[] = [];
  const seenPages = new Set<string>();
  let page = "1";

  while (page) {
    if (seenPages.has(page) || seenPages.size >= MAX_PAGINATION_PAGES) {
      break;
    }
    seenPages.add(page);
    const params = new URLSearchParams({
      ref,
      per_page: "100",
      page,
      ...(options.recursive ? { recursive: "true" } : {}),
      ...(options.dirPath ? { path: options.dirPath } : {}),
    });
    const { data, headers } = await fetchJson<GitLabTreeEntry[]>(
      `${apiBase}/projects/${encodedProject}/repository/tree?${params.toString()}`,
      { headers: buildHeaders(options.token) },
    );
    all.push(...data);
    page = (headers.get("x-next-page") ?? "").trim();
  }

  return all;
}

async function fetchGitLabRawFile(
  apiBase: string,
  encodedProject: string,
  ref: string,
  filePath: string,
  token?: string,
): Promise<string> {
  const encodedFile = encodeGitLabFilePath(filePath);
  const rawUrl = `${apiBase}/projects/${encodedProject}/repository/files/${encodedFile}/raw?ref=${encodeURIComponent(ref)}`;
  const rawResponse = await safeFetch(
    rawUrl,
    {
      headers: buildHeaders(token),
    },
    20_000,
  );
  if (rawResponse.ok) {
    return rawResponse.text();
  }
  if (rawResponse.status !== 404) {
    throw new Error(
      `GitLab raw file fetch failed (${rawResponse.status}) for ${filePath}`,
    );
  }

  const detailUrl = `${apiBase}/projects/${encodedProject}/repository/files/${encodedFile}?ref=${encodeURIComponent(ref)}`;
  const { data } = await fetchJson<GitLabFileDetail>(detailUrl, {
    headers: buildHeaders(token),
  });
  if (data.encoding === "base64" && typeof data.content === "string") {
    return Buffer.from(data.content, "base64").toString("utf8");
  }
  throw new Error(`GitLab file ${filePath} returned unsupported encoding.`);
}

function buildSyncItem(
  host: string,
  projectId: string | number,
  branch: string,
  filePath: string,
  content: string,
  commitSha: string,
): ExternalSyncItem {
  const cleanPath = filePath.replace(/^\/+/u, "");
  return {
    externalUri: buildGitLabUri(host, projectId, branch, cleanPath),
    filename: path.posix.basename(cleanPath),
    title: cleanPath,
    content,
    contentHash: hashContent(content),
    sourceVersion: commitSha,
    mimeType: cleanPath.toLowerCase().endsWith(".md")
      ? "text/markdown"
      : "text/plain",
    metadata: {
      provider: "gitlab",
      host,
      projectId: String(projectId),
      branch,
      path: cleanPath,
      commitSha,
    },
  };
}

export const gitlabConnectorPlugin: ConnectorPlugin<GitLabSyncConfig> = {
  manifest: GITLAB_MANIFEST,

  validateConfig(raw) {
    const normalized = normalizeGitLabRawConfig(raw);
    const parsed = GitLabSyncConfigSchema.parse(normalized);
    return {
      ...parsed,
      baseUrl: normalizeBaseUrl(parsed.baseUrl, DEFAULT_GITLAB_URL),
      projectId:
        typeof parsed.projectId === "string"
          ? parsed.projectId.trim()
          : parsed.projectId,
      ...(parsed.branch?.trim() ? { branch: parsed.branch.trim() } : {}),
    };
  },

  validateDiscoveryConfig(raw) {
    const normalized = normalizeGitLabRawConfig(raw);
    const hasProjectId =
      (typeof normalized.projectId === "string" &&
        normalized.projectId.trim().length > 0) ||
      (typeof normalized.projectId === "number" && normalized.projectId > 0);
    const token =
      typeof normalized.token === "string" ? normalized.token.trim() : "";

    if (hasProjectId) {
      const parsed = GitLabSyncConfigSchema.parse(normalized);
      return {
        ...parsed,
        baseUrl: normalizeBaseUrl(parsed.baseUrl, DEFAULT_GITLAB_URL),
        projectId:
          typeof parsed.projectId === "string"
            ? parsed.projectId.trim()
            : parsed.projectId,
        ...(parsed.branch?.trim() ? { branch: parsed.branch.trim() } : {}),
      };
    }

    if (!token) {
      throw new Error(
        "Provide either a GitLab repository URL / Project ID or a Private Access Token.",
      );
    }

    return {
      ...normalized,
      baseUrl: normalizeBaseUrl(
        typeof normalized.baseUrl === "string" ? normalized.baseUrl : undefined,
        DEFAULT_GITLAB_URL,
      ),
      projectId: "",
      token,
    };
  },

  maskConfig(config): SyncConnectionConfigSummary {
    return {
      baseUrl: normalizeBaseUrl(config.baseUrl, DEFAULT_GITLAB_URL),
      projectId: String(config.projectId),
      ...(config.branch ? { branch: config.branch } : {}),
      ...(config.pathPrefixes ? { pathPrefixes: config.pathPrefixes } : {}),
      ...(config.includeExtensions
        ? { includeExtensions: config.includeExtensions }
        : {}),
      hasToken: Boolean(config.token?.trim()),
      hasAppSecret: false,
      hasWebhookSecret: Boolean(config.webhookSecret?.trim()),
    };
  },

  async testConnection(config): Promise<TestSyncConnectionResponse> {
    const normalizedBaseUrl = normalizeBaseUrl(
      config.baseUrl,
      DEFAULT_GITLAB_URL,
    );
    const { apiBase } = resolveGitLabApiBase(normalizedBaseUrl);
    const projectIdStr = String(config.projectId).trim();

    if (projectIdStr) {
      const encodedProject = encodeGitLabProjectId(config.projectId);
      const { data } = await fetchJson<GitLabProjectInfo>(
        `${apiBase}/projects/${encodedProject}`,
        { headers: buildHeaders(config.token) },
      );
      const pathWithNamespace = data.path_with_namespace ?? projectIdStr;
      return {
        ok: true,
        message: `Connected to ${pathWithNamespace}`,
        details: {
          id: data.id ?? config.projectId,
          name: data.name ?? pathWithNamespace,
          pathWithNamespace,
          baseUrl: normalizedBaseUrl,
          defaultBranch: data.default_branch ?? "main",
          ...(config.branch ? { branch: config.branch } : {}),
          ...(config.pathPrefixes ? { pathPrefixes: config.pathPrefixes } : {}),
        },
      };
    }

    if (!config.token?.trim()) {
      throw new Error(
        "Provide either a GitLab repository URL / Project ID or a Private Access Token.",
      );
    }
    const { data: user } = await fetchJson<GitLabUserInfo>(`${apiBase}/user`, {
      headers: buildHeaders(config.token),
    });
    const username = user.username ?? "user";
    return {
      ok: true,
      message: `Connected as @${username}`,
      details: {
        username,
        name: user.name ?? "",
        baseUrl: normalizedBaseUrl,
        authOnly: true,
      },
    };
  },

  async listResources(config, parentId): Promise<ExternalResourceItem[]> {
    const { apiBase } = resolveGitLabApiBase(config.baseUrl);
    const projectIdStr = String(config.projectId).trim();

    if (!projectIdStr) {
      if (!config.token?.trim()) {
        throw new Error(
          "A Private Access Token is required to list GitLab projects.",
        );
      }
      const { data: projects } = await fetchJson<GitLabProjectInfo[]>(
        `${apiBase}/projects?membership=true&simple=true&order_by=last_activity_at&per_page=50`,
        { headers: buildHeaders(config.token) },
      );
      return projects
        .filter((project) =>
          Boolean(project.path_with_namespace || project.id !== undefined),
        )
        .map((project) => {
          const id = project.path_with_namespace ?? String(project.id ?? "");
          return {
            id,
            name: project.path_with_namespace ?? project.name ?? id,
            path: project.default_branch ?? "main",
            kind: "project",
            ...(project.web_url ? { url: project.web_url } : {}),
            ...(project.last_activity_at
              ? { updatedAt: project.last_activity_at }
              : {}),
          };
        });
    }

    const encodedProject = encodeGitLabProjectId(config.projectId);

    if (parentId === "__branches__") {
      const { data: branches } = await fetchJson<GitLabBranchInfo[]>(
        `${apiBase}/projects/${encodedProject}/repository/branches?per_page=50`,
        { headers: buildHeaders(config.token) },
      );
      return branches
        .filter((branch) => Boolean(branch.name))
        .map((branch) => ({
          id: branch.name ?? "",
          name: branch.name ?? "",
          path: branch.name ?? "",
          kind: "branch",
        }));
    }

    let branch = config.branch;
    if (!branch) {
      const { data: project } = await fetchJson<GitLabProjectInfo>(
        `${apiBase}/projects/${encodedProject}`,
        { headers: buildHeaders(config.token) },
      );
      branch = project.default_branch ?? "main";
    }
    const entries = await listGitLabTree(apiBase, encodedProject, branch, {
      recursive: false,
      dirPath: parentId,
      token: config.token,
    });
    return entries
      .filter((entry) => Boolean(entry.path && entry.name))
      .map((entry) => ({
        id: entry.path ?? entry.name ?? "",
        name: entry.name ?? entry.path ?? "",
        path: entry.path ?? "",
        kind: entry.type === "tree" ? "folder" : "file",
      }));
  },

  async fetchChanges(
    config,
    cursor,
    syncMode: SyncMode,
  ): Promise<ExternalFetchResult> {
    const { host, apiBase } = resolveGitLabApiBase(config.baseUrl);
    const encodedProject = encodeGitLabProjectId(config.projectId);
    const headers = buildHeaders(config.token);
    const prefixes = normalizePathPrefixes(config.pathPrefixes);
    const extensions = normalizeExtensions(config.includeExtensions);

    let branch = config.branch;
    if (!branch) {
      const { data: project } = await fetchJson<GitLabProjectInfo>(
        `${apiBase}/projects/${encodedProject}`,
        { headers },
      );
      branch = project.default_branch ?? "main";
    }

    const { data: branchInfo } = await fetchJson<GitLabBranchInfo>(
      `${apiBase}/projects/${encodedProject}/repository/branches/${encodeURIComponent(branch)}`,
      { headers },
    );
    const headSha = branchInfo.commit?.id ?? branch;

    const prevCommitSha =
      cursor && typeof cursor.commitSha === "string" ? cursor.commitSha : null;
    const prevBranch =
      cursor && typeof cursor.branch === "string" ? cursor.branch : null;
    const prevFiles: Record<string, string> = {};
    if (cursor && isRecord(cursor.files)) {
      for (const [k, v] of Object.entries(cursor.files)) {
        if (typeof v === "string") prevFiles[k] = v;
      }
    }

    if (
      syncMode === "incremental" &&
      prevCommitSha === headSha &&
      prevBranch === branch
    ) {
      return {
        added: [],
        updated: [],
        deleted: [],
        skipped: Object.keys(prevFiles).length,
        nextCursor: { commitSha: headSha, branch, files: prevFiles },
      };
    }

    const added: ExternalSyncItem[] = [];
    const updated: ExternalSyncItem[] = [];
    const deleted: string[] = [];
    let skipped = 0;

    if (
      syncMode === "incremental" &&
      prevCommitSha &&
      prevBranch === branch &&
      Object.keys(prevFiles).length > 0
    ) {
      const params = new URLSearchParams({
        from: prevCommitSha,
        to: headSha,
        straight: "true",
      });
      const cmpResult = await fetchJson<GitLabCompareResponse>(
        `${apiBase}/projects/${encodedProject}/repository/compare?${params.toString()}`,
        { headers },
      ).catch(() => null);
      const cmp = cmpResult?.data;
      if (cmp && !cmp.compare_timeout && Array.isArray(cmp.diffs)) {
        const nextFiles: Record<string, string> = { ...prevFiles };
        const touched = new Set<string>();
        const toFetch: string[] = [];

        for (const diff of cmp.diffs) {
          const oldPath = diff.old_path?.replace(/^\/+/u, "");
          const newPath = diff.new_path?.replace(/^\/+/u, "");

          if (diff.deleted_file && oldPath) {
            if (oldPath in nextFiles) {
              delete nextFiles[oldPath];
              deleted.push(
                buildGitLabUri(host, config.projectId, branch, oldPath),
              );
            }
            touched.add(oldPath);
            continue;
          }

          if (diff.renamed_file && oldPath && oldPath in nextFiles) {
            delete nextFiles[oldPath];
            deleted.push(
              buildGitLabUri(host, config.projectId, branch, oldPath),
            );
            touched.add(oldPath);
          }

          if (
            !newPath ||
            !shouldIncludeFilePath(newPath, prefixes, extensions)
          ) {
            continue;
          }
          touched.add(newPath);
          toFetch.push(newPath);
        }

        const fetchedItems = await mapWithConcurrency(
          toFetch,
          FETCH_CONCURRENCY,
          async (newPath) => {
            const content = await fetchGitLabRawFile(
              apiBase,
              encodedProject,
              headSha,
              newPath,
              config.token,
            );
            return {
              newPath,
              item: buildSyncItem(
                host,
                config.projectId,
                branch,
                newPath,
                content,
                headSha,
              ),
            };
          },
        );

        for (const { newPath, item } of fetchedItems) {
          const existed = newPath in prevFiles;
          nextFiles[newPath] = item.contentHash;
          if (existed) {
            updated.push(item);
          } else {
            added.push(item);
          }
        }

        skipped = Object.keys(prevFiles).filter((p) => !touched.has(p)).length;

        return {
          added,
          updated,
          deleted,
          skipped,
          nextCursor: { commitSha: headSha, branch, files: nextFiles },
          truncated: false,
          totalDiscovered: Object.keys(nextFiles).length,
        };
      }
    }

    const entries = await listGitLabTree(apiBase, encodedProject, headSha, {
      recursive: true,
      token: config.token,
    });
    const matchingBlobs = entries.filter(
      (entry): entry is { path: string; type: string; id?: string } =>
        entry.type === "blob" &&
        typeof entry.path === "string" &&
        shouldIncludeFilePath(entry.path, prefixes, extensions),
    );
    const totalDiscovered = matchingBlobs.length;
    const truncated = totalDiscovered > MAX_FILES_PER_SYNC;
    const blobs = matchingBlobs.slice(0, MAX_FILES_PER_SYNC);

    const nextFiles: Record<string, string> = {};
    const blobsToFetch: Array<{ cleanPath: string; blobId: string }> = [];

    for (const blob of blobs) {
      const cleanPath = blob.path.replace(/^\/+/u, "");
      const blobId = blob.id ?? "";
      if (
        syncMode === "incremental" &&
        blobId &&
        prevFiles[cleanPath] === blobId
      ) {
        nextFiles[cleanPath] = blobId;
        skipped += 1;
        continue;
      }
      blobsToFetch.push({ cleanPath, blobId });
    }

    const fetchedBlobs = await mapWithConcurrency(
      blobsToFetch,
      FETCH_CONCURRENCY,
      async ({ cleanPath, blobId }) => {
        const content = await fetchGitLabRawFile(
          apiBase,
          encodedProject,
          headSha,
          cleanPath,
          config.token,
        );
        return {
          cleanPath,
          blobId,
          item: buildSyncItem(
            host,
            config.projectId,
            branch,
            cleanPath,
            content,
            headSha,
          ),
        };
      },
    );

    for (const { cleanPath, blobId, item } of fetchedBlobs) {
      nextFiles[cleanPath] = blobId || item.contentHash;
      if (cleanPath in prevFiles) {
        updated.push(item);
      } else {
        added.push(item);
      }
    }

    for (const prevPath of Object.keys(prevFiles)) {
      if (!(prevPath in nextFiles)) {
        deleted.push(buildGitLabUri(host, config.projectId, branch, prevPath));
      }
    }

    return {
      added,
      updated,
      deleted,
      skipped,
      nextCursor: { commitSha: headSha, branch, files: nextFiles },
      truncated,
      totalDiscovered,
    };
  },
};
