import path from "node:path";
import {
  type ConnectorPluginManifest,
  type ExternalResourceItem,
  type GitHubSyncConfig,
  GitHubSyncConfigSchema,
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

const DEFAULT_GITHUB_API = "https://api.github.com";
const MAX_FILES_PER_SYNC = 200;
const FETCH_CONCURRENCY = 6;

interface GitHubRepoInfo {
  full_name?: string;
  default_branch?: string;
  private?: boolean;
  html_url?: string;
  description?: string | null;
  updated_at?: string;
}

interface GitHubUserInfo {
  login?: string;
  name?: string | null;
}

interface GitHubBranchInfo {
  name?: string;
}

export interface ParsedGitHubRepoUrl {
  owner: string;
  repo: string;
  baseUrl?: string;
  branch?: string;
  pathPrefixes?: string[];
}

const PUBLIC_GITHUB_HOSTS = new Set([
  "github.com",
  "www.github.com",
  "api.github.com",
]);

export function parseGitHubRepoUrl(rawUrl: string): ParsedGitHubRepoUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (!trimmed.includes("://")) {
    const shorthand = trimmed
      .replace(/^\/+/u, "")
      .replace(/\/+$/u, "")
      .replace(/\.git$/iu, "");
    const parts = shorthand.split("/").filter(Boolean);
    if (parts.length === 2 && !parts[0]?.includes(".")) {
      return { owner: parts[0]!, repo: parts[1]! };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const segments = parsed.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment))
    .filter(Boolean);
  if (segments.length < 2) return null;

  const owner = segments[0]!;
  const repo = segments[1]!.replace(/\.git$/iu, "");
  if (!owner || !repo) return null;

  const host = parsed.hostname.toLowerCase();
  const baseUrl = PUBLIC_GITHUB_HOSTS.has(host)
    ? undefined
    : `${parsed.origin}/api/v3`;

  let branch: string | undefined;
  let pathPrefixes: string[] | undefined;

  if (segments[2] === "tree" && segments[3]) {
    branch = segments[3];
    const subPath = segments
      .slice(4)
      .join("/")
      .replace(/^\/+|\/+$/gu, "");
    if (subPath) {
      pathPrefixes = [subPath];
    }
  }

  return {
    owner,
    repo,
    ...(baseUrl ? { baseUrl } : {}),
    ...(branch ? { branch } : {}),
    ...(pathPrefixes ? { pathPrefixes } : {}),
  };
}

function normalizeGitHubRawConfig(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw };
  for (const key of [
    "baseUrl",
    "owner",
    "repo",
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

  if (typeof normalized.repoUrl === "string") {
    const parsedUrl = parseGitHubRepoUrl(normalized.repoUrl);
    if (!parsedUrl) {
      throw new Error(
        `Invalid GitHub repository URL: "${normalized.repoUrl}".`,
      );
    }
    if (!normalized.owner) normalized.owner = parsedUrl.owner;
    if (!normalized.repo) normalized.repo = parsedUrl.repo;
    if (!normalized.baseUrl && parsedUrl.baseUrl) {
      normalized.baseUrl = parsedUrl.baseUrl;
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

interface GitHubCommitInfo {
  sha?: string;
}

interface GitHubTreeResponse {
  sha?: string;
  truncated?: boolean;
  tree?: Array<{
    path?: string;
    type?: string;
    sha?: string;
    size?: number;
  }>;
}

interface GitHubCompareResponse {
  status?: string;
  files?: Array<{
    filename?: string;
    previous_filename?: string;
    status?: string;
    sha?: string;
  }>;
}

interface GitHubContentItem {
  name?: string;
  path?: string;
  type?: string;
  sha?: string;
  html_url?: string;
  encoding?: string;
  content?: string;
}

const GITHUB_MANIFEST: ConnectorPluginManifest = {
  id: "github",
  name: "GitHub",
  description:
    "Sync Markdown, documentation, and source code from GitHub or GitHub Enterprise repositories.",
  category: "git",
  uriScheme: "github",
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
      placeholder: "https://github.com/owner/repo",
    },
    {
      key: "token",
      label: "Personal Access Token",
      type: "secret",
      required: false,
      group: "auth",
      placeholder: "ghp_...",
      helpText: "Required for private repositories and higher rate limits.",
    },
    {
      key: "owner",
      label: "Owner / Organization",
      type: "text",
      required: true,
      group: "scope",
      placeholder: "octocat",
    },
    {
      key: "repo",
      label: "Repository",
      type: "text",
      required: true,
      group: "scope",
      placeholder: "platform-docs",
    },
    {
      key: "branch",
      label: "Branch",
      type: "text",
      required: false,
      group: "scope",
      placeholder: "main",
      helpText: "Defaults to the repository default branch when omitted.",
    },
    {
      key: "baseUrl",
      label: "API Base URL",
      type: "url",
      required: false,
      group: "advanced",
      placeholder: DEFAULT_GITHUB_API,
      defaultValue: DEFAULT_GITHUB_API,
      helpText: "Override for GitHub Enterprise Server.",
    },
    {
      key: "pathPrefixes",
      label: "Path Prefixes",
      type: "string-list",
      required: false,
      group: "advanced",
      placeholder: "docs, rfcs",
      helpText: "Optional directory prefixes to include.",
    },
    {
      key: "includeExtensions",
      label: "File Extensions",
      type: "string-list",
      required: false,
      group: "advanced",
      placeholder: ".md, .mdx, .ts",
    },
    {
      key: "webhookSecret",
      label: "Webhook Secret",
      type: "secret",
      required: false,
      group: "advanced",
      placeholder: "whsec_...",
      helpText:
        "Shared secret used to verify X-Hub-Signature-256 on push webhooks.",
    },
  ],
};

function buildHeaders(
  token?: string,
  accept = "application/vnd.github+json",
): Record<string, string> {
  return {
    Accept: accept,
    "User-Agent": "okf-kb-platform",
    ...(token?.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
  };
}

function encodeGitHubPath(filePath: string): string {
  return filePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildGitHubUri(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
): string {
  return `github://${owner}/${repo}@${branch}/${filePath.replace(/^\/+/u, "")}`;
}

async function fetchGitHubFileContent(
  apiBase: string,
  owner: string,
  repo: string,
  ref: string,
  filePath: string,
  token?: string,
): Promise<string> {
  const url = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}?ref=${encodeURIComponent(ref)}`;
  const response = await safeFetch(
    url,
    {
      headers: buildHeaders(token, "application/vnd.github.raw+json"),
    },
    20_000,
  );
  if (!response.ok) {
    throw new Error(
      `GitHub file fetch failed (${response.status}) for ${filePath}`,
    );
  }
  const contentType = (
    response.headers.get("content-type") ?? ""
  ).toLowerCase();
  const body = await response.text();
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(body) as GitHubContentItem;
      if (parsed.encoding === "base64" && typeof parsed.content === "string") {
        return Buffer.from(
          parsed.content.replace(/\s+/gu, ""),
          "base64",
        ).toString("utf8");
      }
      if (typeof parsed.content === "string") {
        return parsed.content;
      }
    } catch {
      return body;
    }
  }
  return body;
}

function buildSyncItem(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  content: string,
  sourceVersion: string,
): ExternalSyncItem {
  const cleanPath = filePath.replace(/^\/+/u, "");
  return {
    externalUri: buildGitHubUri(owner, repo, branch, cleanPath),
    filename: path.posix.basename(cleanPath),
    title: cleanPath,
    content,
    contentHash: hashContent(content),
    sourceVersion,
    mimeType: cleanPath.toLowerCase().endsWith(".md")
      ? "text/markdown"
      : "text/plain",
    metadata: {
      provider: "github",
      owner,
      repo,
      branch,
      path: cleanPath,
      commitSha: sourceVersion,
    },
  };
}

export const githubConnectorPlugin: ConnectorPlugin<GitHubSyncConfig> = {
  manifest: GITHUB_MANIFEST,

  validateConfig(raw) {
    const normalized = normalizeGitHubRawConfig(raw);
    const parsed = GitHubSyncConfigSchema.parse(normalized);
    return {
      ...parsed,
      baseUrl: normalizeBaseUrl(parsed.baseUrl, DEFAULT_GITHUB_API),
      owner: parsed.owner.trim(),
      repo: parsed.repo.trim(),
      ...(parsed.branch?.trim() ? { branch: parsed.branch.trim() } : {}),
    };
  },

  validateDiscoveryConfig(raw) {
    const normalized = normalizeGitHubRawConfig(raw);
    const owner =
      typeof normalized.owner === "string" ? normalized.owner.trim() : "";
    const repo =
      typeof normalized.repo === "string" ? normalized.repo.trim() : "";
    const token =
      typeof normalized.token === "string" ? normalized.token.trim() : "";

    if (owner && repo) {
      const parsed = GitHubSyncConfigSchema.parse({
        ...normalized,
        owner,
        repo,
      });
      return {
        ...parsed,
        baseUrl: normalizeBaseUrl(parsed.baseUrl, DEFAULT_GITHUB_API),
        owner: parsed.owner.trim(),
        repo: parsed.repo.trim(),
        ...(parsed.branch?.trim() ? { branch: parsed.branch.trim() } : {}),
      };
    }

    if (!token) {
      throw new Error(
        "Provide either a GitHub repository URL (owner/repo) or a Personal Access Token.",
      );
    }

    const baseUrl = normalizeBaseUrl(
      typeof normalized.baseUrl === "string" ? normalized.baseUrl : undefined,
      DEFAULT_GITHUB_API,
    );
    return {
      ...normalized,
      baseUrl,
      owner: "",
      repo: "",
      token,
    };
  },

  maskConfig(config): SyncConnectionConfigSummary {
    return {
      baseUrl: normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API),
      owner: config.owner,
      repo: config.repo,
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
    const apiBase = normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API);
    if (config.owner && config.repo) {
      const { data } = await fetchJson<GitHubRepoInfo>(
        `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
        { headers: buildHeaders(config.token) },
      );
      const fullName = data.full_name ?? `${config.owner}/${config.repo}`;
      return {
        ok: true,
        message: `Connected to ${fullName}`,
        details: {
          fullName,
          owner: config.owner,
          repo: config.repo,
          baseUrl: apiBase,
          defaultBranch: data.default_branch ?? "main",
          private: Boolean(data.private),
          description: data.description ?? "",
          ...(config.branch ? { branch: config.branch } : {}),
          ...(config.pathPrefixes ? { pathPrefixes: config.pathPrefixes } : {}),
        },
      };
    }

    if (!config.token?.trim()) {
      throw new Error(
        "Provide either a GitHub repository URL (owner/repo) or a Personal Access Token.",
      );
    }
    const { data: user } = await fetchJson<GitHubUserInfo>(`${apiBase}/user`, {
      headers: buildHeaders(config.token),
    });
    const login = user.login ?? "user";
    return {
      ok: true,
      message: `Connected as @${login}`,
      details: {
        login,
        name: user.name ?? "",
        baseUrl: apiBase,
        authOnly: true,
      },
    };
  },

  async listResources(config, parentId): Promise<ExternalResourceItem[]> {
    const apiBase = normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API);

    if (!config.owner || !config.repo) {
      if (!config.token?.trim()) {
        throw new Error(
          "A Personal Access Token is required to list repositories.",
        );
      }
      const { data: repos } = await fetchJson<GitHubRepoInfo[]>(
        `${apiBase}/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member`,
        { headers: buildHeaders(config.token) },
      );
      return repos
        .filter((repo) => Boolean(repo.full_name))
        .map((repo) => ({
          id: repo.full_name ?? "",
          name: repo.full_name ?? "",
          path: repo.default_branch ?? "main",
          kind: "repo",
          ...(repo.html_url ? { url: repo.html_url } : {}),
          ...(repo.updated_at ? { updatedAt: repo.updated_at } : {}),
        }));
    }

    if (parentId === "__branches__") {
      const { data: branches } = await fetchJson<GitHubBranchInfo[]>(
        `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/branches?per_page=50`,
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

    const repoInfo = await fetchJson<GitHubRepoInfo>(
      `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
      { headers: buildHeaders(config.token) },
    );
    const branch = config.branch ?? repoInfo.data.default_branch ?? "main";
    const subPath = parentId ? `/${encodeGitHubPath(parentId)}` : "";
    const url = `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents${subPath}?ref=${encodeURIComponent(branch)}`;
    const { data } = await fetchJson<GitHubContentItem | GitHubContentItem[]>(
      url,
      { headers: buildHeaders(config.token) },
    );
    const entries = Array.isArray(data) ? data : [data];
    return entries
      .filter((entry) => Boolean(entry.path && entry.name))
      .map((entry) => ({
        id: entry.path ?? entry.name ?? "",
        name: entry.name ?? entry.path ?? "",
        path: entry.path ?? "",
        kind: entry.type === "dir" ? "folder" : "file",
        ...(entry.html_url ? { url: entry.html_url } : {}),
      }));
  },

  async fetchChanges(
    config,
    cursor,
    syncMode: SyncMode,
  ): Promise<ExternalFetchResult> {
    const apiBase = normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API);
    const headers = buildHeaders(config.token);
    const prefixes = normalizePathPrefixes(config.pathPrefixes);
    const extensions = normalizeExtensions(config.includeExtensions);

    let branch = config.branch;
    if (!branch) {
      const { data: repoInfo } = await fetchJson<GitHubRepoInfo>(
        `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
        { headers },
      );
      branch = repoInfo.default_branch ?? "main";
    }

    const { data: commitInfo } = await fetchJson<GitHubCommitInfo>(
      `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/commits/${encodeURIComponent(branch)}`,
      { headers },
    );
    const headSha = commitInfo.sha ?? branch;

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
      const cmpResult = await fetchJson<GitHubCompareResponse>(
        `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/compare/${encodeURIComponent(prevCommitSha)}...${encodeURIComponent(headSha)}`,
        { headers },
      ).catch(() => null);
      const cmp = cmpResult?.data;
      if (cmp && Array.isArray(cmp.files) && cmp.files.length < 300) {
        const nextFiles: Record<string, string> = { ...prevFiles };
        const touched = new Set<string>();
        const toFetch: Array<{ filename: string; sha?: string }> = [];

        for (const diff of cmp.files) {
          const filename = diff.filename?.replace(/^\/+/u, "");
          const previousFilename = diff.previous_filename?.replace(/^\/+/u, "");

          if (diff.status === "removed" && filename) {
            if (filename in nextFiles) {
              delete nextFiles[filename];
              deleted.push(
                buildGitHubUri(config.owner, config.repo, branch, filename),
              );
            }
            touched.add(filename);
            continue;
          }

          if (
            diff.status === "renamed" &&
            previousFilename &&
            previousFilename in nextFiles
          ) {
            delete nextFiles[previousFilename];
            deleted.push(
              buildGitHubUri(
                config.owner,
                config.repo,
                branch,
                previousFilename,
              ),
            );
            touched.add(previousFilename);
          }

          if (
            !filename ||
            !shouldIncludeFilePath(filename, prefixes, extensions)
          ) {
            continue;
          }
          touched.add(filename);
          toFetch.push({ filename, sha: diff.sha });
        }

        const fetchedItems = await mapWithConcurrency(
          toFetch,
          FETCH_CONCURRENCY,
          async (entry) => {
            const content = await fetchGitHubFileContent(
              apiBase,
              config.owner,
              config.repo,
              headSha,
              entry.filename,
              config.token,
            );
            return {
              filename: entry.filename,
              sha: entry.sha,
              item: buildSyncItem(
                config.owner,
                config.repo,
                branch,
                entry.filename,
                content,
                headSha,
              ),
            };
          },
        );

        for (const { filename, sha, item } of fetchedItems) {
          const existed = filename in prevFiles;
          nextFiles[filename] = sha ?? item.contentHash;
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

    const { data: treeData } = await fetchJson<GitHubTreeResponse>(
      `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/trees/${encodeURIComponent(headSha)}?recursive=1`,
      { headers },
    );

    const matchingBlobs = (treeData.tree ?? []).filter(
      (entry): entry is { path: string; type: string; sha?: string } =>
        entry.type === "blob" &&
        typeof entry.path === "string" &&
        shouldIncludeFilePath(entry.path, prefixes, extensions),
    );
    const totalDiscovered = matchingBlobs.length;
    const truncated =
      Boolean(treeData.truncated) || totalDiscovered > MAX_FILES_PER_SYNC;
    const blobs = matchingBlobs.slice(0, MAX_FILES_PER_SYNC);

    const nextFiles: Record<string, string> = {};
    const blobsToFetch: Array<{ cleanPath: string; blobSha: string }> = [];

    for (const blob of blobs) {
      const cleanPath = blob.path.replace(/^\/+/u, "");
      const blobSha = blob.sha ?? "";
      if (
        syncMode === "incremental" &&
        blobSha &&
        prevFiles[cleanPath] === blobSha
      ) {
        nextFiles[cleanPath] = blobSha;
        skipped += 1;
        continue;
      }
      blobsToFetch.push({ cleanPath, blobSha });
    }

    const fetchedBlobs = await mapWithConcurrency(
      blobsToFetch,
      FETCH_CONCURRENCY,
      async ({ cleanPath, blobSha }) => {
        const content = await fetchGitHubFileContent(
          apiBase,
          config.owner,
          config.repo,
          headSha,
          cleanPath,
          config.token,
        );
        return {
          cleanPath,
          blobSha,
          item: buildSyncItem(
            config.owner,
            config.repo,
            branch,
            cleanPath,
            content,
            headSha,
          ),
        };
      },
    );

    for (const { cleanPath, blobSha, item } of fetchedBlobs) {
      nextFiles[cleanPath] = blobSha || item.contentHash;
      if (cleanPath in prevFiles) {
        updated.push(item);
      } else {
        added.push(item);
      }
    }

    for (const prevPath of Object.keys(prevFiles)) {
      if (!(prevPath in nextFiles)) {
        deleted.push(
          buildGitHubUri(config.owner, config.repo, branch, prevPath),
        );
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
