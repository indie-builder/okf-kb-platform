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
  normalizeBaseUrl,
  normalizeExtensions,
  normalizePathPrefixes,
  shouldIncludeFilePath,
} from "./plugin.js";

const DEFAULT_GITHUB_API = "https://api.github.com";
const MAX_FILES_PER_SYNC = 200;

interface GitHubRepoInfo {
  full_name?: string;
  default_branch?: string;
  private?: boolean;
  html_url?: string;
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
      key: "owner",
      label: "Owner / Organization",
      type: "text",
      required: true,
      placeholder: "octocat",
    },
    {
      key: "repo",
      label: "Repository",
      type: "text",
      required: true,
      placeholder: "platform-docs",
    },
    {
      key: "branch",
      label: "Branch",
      type: "text",
      required: false,
      placeholder: "main",
      helpText: "Defaults to the repository default branch when omitted.",
    },
    {
      key: "baseUrl",
      label: "API Base URL",
      type: "url",
      required: false,
      placeholder: DEFAULT_GITHUB_API,
      defaultValue: DEFAULT_GITHUB_API,
      helpText: "Override for GitHub Enterprise Server.",
    },
    {
      key: "pathPrefixes",
      label: "Path Prefixes",
      type: "string-list",
      required: false,
      placeholder: "docs, rfcs",
      helpText: "Optional directory prefixes to include.",
    },
    {
      key: "includeExtensions",
      label: "File Extensions",
      type: "string-list",
      required: false,
      placeholder: ".md, .mdx, .ts",
    },
    {
      key: "token",
      label: "Personal Access Token",
      type: "secret",
      required: false,
      placeholder: "ghp_...",
      helpText: "Required for private repositories and higher rate limits.",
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
  const response = await fetch(url, {
    headers: buildHeaders(token, "application/vnd.github.raw+json"),
    signal: AbortSignal.timeout(20_000),
  });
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
    const parsed = GitHubSyncConfigSchema.parse(raw);
    return {
      ...parsed,
      baseUrl: normalizeBaseUrl(parsed.baseUrl, DEFAULT_GITHUB_API),
      owner: parsed.owner.trim(),
      repo: parsed.repo.trim(),
      ...(parsed.branch?.trim() ? { branch: parsed.branch.trim() } : {}),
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
    };
  },

  async testConnection(config): Promise<TestSyncConnectionResponse> {
    const apiBase = normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API);
    const { data } = await fetchJson<GitHubRepoInfo>(
      `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
      { headers: buildHeaders(config.token) },
    );
    return {
      ok: true,
      message: `Connected to ${data.full_name ?? `${config.owner}/${config.repo}`}`,
      details: {
        fullName: data.full_name ?? `${config.owner}/${config.repo}`,
        defaultBranch: data.default_branch ?? "main",
        private: Boolean(data.private),
      },
    };
  },

  async listResources(config, parentId): Promise<ExternalResourceItem[]> {
    const apiBase = normalizeBaseUrl(config.baseUrl, DEFAULT_GITHUB_API);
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
      try {
        const { data: cmp } = await fetchJson<GitHubCompareResponse>(
          `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/compare/${encodeURIComponent(prevCommitSha)}...${encodeURIComponent(headSha)}`,
          { headers },
        );
        if (Array.isArray(cmp.files) && cmp.files.length < 300) {
          const nextFiles: Record<string, string> = { ...prevFiles };
          const touched = new Set<string>();

          for (const diff of cmp.files) {
            const filename = diff.filename?.replace(/^\/+/u, "");
            const previousFilename = diff.previous_filename?.replace(
              /^\/+/u,
              "",
            );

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
            const content = await fetchGitHubFileContent(
              apiBase,
              config.owner,
              config.repo,
              headSha,
              filename,
              config.token,
            );
            const item = buildSyncItem(
              config.owner,
              config.repo,
              branch,
              filename,
              content,
              headSha,
            );
            const existed = filename in prevFiles;
            nextFiles[filename] = diff.sha ?? item.contentHash;
            if (existed) {
              updated.push(item);
            } else {
              added.push(item);
            }
          }

          skipped = Object.keys(prevFiles).filter(
            (p) => !touched.has(p),
          ).length;

          return {
            added,
            updated,
            deleted,
            skipped,
            nextCursor: { commitSha: headSha, branch, files: nextFiles },
          };
        }
      } catch {
        // Fall through to full tree sync on compare failure / force-push
      }
    }

    const { data: treeData } = await fetchJson<GitHubTreeResponse>(
      `${apiBase}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/trees/${encodeURIComponent(headSha)}?recursive=1`,
      { headers },
    );

    const blobs = (treeData.tree ?? [])
      .filter(
        (entry): entry is { path: string; type: string; sha?: string } =>
          entry.type === "blob" &&
          typeof entry.path === "string" &&
          shouldIncludeFilePath(entry.path, prefixes, extensions),
      )
      .slice(0, MAX_FILES_PER_SYNC);

    const nextFiles: Record<string, string> = {};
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

      const content = await fetchGitHubFileContent(
        apiBase,
        config.owner,
        config.repo,
        headSha,
        cleanPath,
        config.token,
      );
      const item = buildSyncItem(
        config.owner,
        config.repo,
        branch,
        cleanPath,
        content,
        headSha,
      );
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
    };
  },
};
