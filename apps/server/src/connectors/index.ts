import { execFile } from "node:child_process";
import { access, mkdir, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DataSourceType, DocreaderPage } from "@okf-kb/shared";
import { AppError, badRequest, errorMessage } from "../services/errors.js";
import { parseDocumentWithDocreader } from "./docreader.js";
import { assertSafeOutboundUrl, safeFetch } from "./external/plugin.js";

const execFileAsync = promisify(execFile);

const SKIPPED_GIT_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".turbo",
]);

const SKIPPED_GIT_FILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
]);

const MAX_GIT_FILE_BYTES = 512 * 1024;
const MAX_GIT_FILES = 100;

export interface ConnectorFetchInput {
  type: DataSourceType;
  name: string;
  kbId: string;
  sourceId: string;
  uri?: string;
  filename?: string;
  content?: string;
  contentBase64?: string;
  rawBytes?: Uint8Array;
  mimeType?: string;
  config: Record<string, unknown>;
  dataDir: string;
  docreaderUrl?: string;
  requestId?: string;
}

export interface ConnectorFetchResult {
  markdown: string;
  pages: DocreaderPage[];
  contentHash: string;
  uri?: string;
  mimeType: string;
  metadata: Record<string, unknown>;
}

export async function fetchSourceContent(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  switch (input.type) {
    case "upload":
      return fetchUploadSource(input);
    case "url":
      return fetchUrlSource(input);
    case "git":
      return fetchGitSource(input);
    case "feishu":
      return fetchFeishuSource(input);
    case "notion":
      return fetchNotionSource(input);
  }
}

async function fetchUploadSource(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  let bytes: Uint8Array;
  if (input.rawBytes) {
    bytes = input.rawBytes;
  } else if (input.contentBase64) {
    bytes = new Uint8Array(Buffer.from(input.contentBase64, "base64"));
  } else if (input.content !== undefined) {
    bytes = new TextEncoder().encode(input.content);
  } else {
    throw badRequest(
      "Upload source requires a multipart file, content, or contentBase64.",
    );
  }

  const filename =
    input.filename ??
    stringFromConfig(input.config, "filename") ??
    (input.name.includes(".") ? input.name : `${input.name}.md`);

  const parsed = await parseDocumentWithDocreader(
    {
      filename,
      content: bytes,
      mimeType: input.mimeType,
      requestId: input.requestId,
    },
    input.docreaderUrl,
  );

  return {
    markdown: parsed.markdown,
    pages: parsed.pages,
    contentHash: sha256(parsed.markdown),
    uri: input.uri ?? `doc://${input.sourceId}`,
    mimeType: parsed.mime_type,
    metadata: {
      ...parsed.metadata,
      filename: parsed.filename,
    },
  };
}

async function fetchUrlSource(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  const rawUrl =
    input.uri ??
    stringFromConfig(input.config, "url") ??
    stringFromConfig(input.config, "uri");
  if (!rawUrl) {
    throw badRequest("URL source requires a valid http(s) uri or url.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = await assertSafeOutboundUrl(rawUrl);
  } catch (error) {
    throw badRequest(errorMessage(error));
  }

  let response: Response;
  try {
    response = await safeFetch(
      parsedUrl.toString(),
      {
        headers: {
          "User-Agent": "OKF-KB-Platform/0.1.0",
          Accept:
            "text/markdown, text/html, text/plain, application/json;q=0.9",
        },
      },
      20_000,
    );
  } catch (error) {
    throw badRequest(
      `Failed to fetch ${parsedUrl.toString()}: ${errorMessage(error)}`,
    );
  }
  if (!response.ok) {
    throw badRequest(
      `Failed to fetch ${parsedUrl.toString()} (HTTP ${response.status}).`,
    );
  }

  const contentType =
    response.headers.get("content-type")?.split(";")[0]?.trim() || "text/html";
  const bytes = new Uint8Array(await response.arrayBuffer());
  const urlBase =
    path.posix.basename(parsedUrl.pathname) ||
    (contentType.includes("markdown") ? "page.md" : "page.html");
  const filename = urlBase.includes(".")
    ? urlBase
    : contentType.includes("markdown")
      ? `${urlBase}.md`
      : `${urlBase}.html`;

  const parsed = await parseDocumentWithDocreader(
    {
      filename,
      content: bytes,
      mimeType: contentType,
      requestId: input.requestId,
    },
    input.docreaderUrl,
  );

  return {
    markdown: parsed.markdown,
    pages: parsed.pages,
    contentHash: sha256(parsed.markdown),
    uri: parsedUrl.toString(),
    mimeType: parsed.mime_type,
    metadata: {
      ...parsed.metadata,
      url: parsedUrl.toString(),
      webResource: `web://${parsedUrl.toString()}`,
    },
  };
}

async function fetchGitSource(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  const repoTarget =
    input.uri ??
    stringFromConfig(input.config, "repoUrl") ??
    stringFromConfig(input.config, "repoPath") ??
    stringFromConfig(input.config, "url");
  if (!repoTarget) {
    throw badRequest(
      "Git source requires a repository URL or local repository path in uri / config.repoUrl.",
    );
  }

  const branch = stringFromConfig(input.config, "branch");
  let repoRoot: string;
  let isLocal = false;

  if (repoTarget.startsWith("-")) {
    throw badRequest(`Invalid Git repository target: ${repoTarget}`);
  }

  const isRemoteGitTarget =
    /^https?:\/\//iu.test(repoTarget) ||
    /^ssh:\/\//iu.test(repoTarget) ||
    /^git:\/\//iu.test(repoTarget) ||
    /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:.+/u.test(repoTarget);

  if (
    repoTarget.startsWith("file://") ||
    repoTarget.startsWith("file:") ||
    repoTarget.startsWith("/") ||
    repoTarget.startsWith("./") ||
    repoTarget.startsWith("../") ||
    repoTarget.startsWith("~") ||
    !isRemoteGitTarget
  ) {
    const allowLocal =
      process.env.ALLOW_LOCAL_GIT_PATHS?.trim().toLowerCase() === "true" ||
      process.env.ALLOW_LOCAL_GIT_PATHS?.trim() === "1";
    if (!allowLocal) {
      throw badRequest(
        "Local Git repository paths are disabled. Set ALLOW_LOCAL_GIT_PATHS=true to enable local path ingestion.",
      );
    }

    let rawLocalPath: string;
    if (repoTarget.startsWith("file://")) {
      try {
        rawLocalPath = decodeURIComponent(new URL(repoTarget).pathname);
      } catch {
        throw badRequest(`Invalid file:// Git repository URL: ${repoTarget}`);
      }
    } else if (repoTarget.startsWith("file:")) {
      rawLocalPath = repoTarget.slice("file:".length);
    } else {
      rawLocalPath = repoTarget;
    }

    const resolvedLocal = path.resolve(rawLocalPath);
    try {
      repoRoot = await realpath(resolvedLocal);
    } catch (error) {
      throw badRequest(
        `Git repository path is not accessible: ${repoTarget} (${errorMessage(error)})`,
      );
    }

    const rawAllowedRoots = process.env.ALLOWED_LOCAL_GIT_ROOTS?.trim();
    if (rawAllowedRoots) {
      const configuredRoots = rawAllowedRoots
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      const canonicalRoots: string[] = [];
      for (const root of configuredRoots) {
        const resolved = await realpath(path.resolve(root)).catch(() => null);
        if (resolved) canonicalRoots.push(resolved);
      }
      const allowed = canonicalRoots.some(
        (root) =>
          repoRoot === root || repoRoot.startsWith(`${root}${path.sep}`),
      );
      if (!allowed) {
        throw badRequest(
          "Local Git repository path is outside ALLOWED_LOCAL_GIT_ROOTS.",
        );
      }
    }
    isLocal = true;
  } else {
    if (/^https?:\/\//iu.test(repoTarget)) {
      try {
        await assertSafeOutboundUrl(repoTarget);
      } catch (error) {
        throw badRequest(errorMessage(error));
      }
    }
    repoRoot = path.join(input.dataDir, "repos", input.kbId, input.sourceId);
    await cloneOrUpdateGitRepo(repoTarget, repoRoot, branch);
  }

  try {
    const info = await stat(repoRoot);
    if (!info.isDirectory()) {
      throw badRequest(`Git repository path is not a directory: ${repoRoot}`);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest(
      `Git repository path is not accessible: ${repoTarget} (${errorMessage(error)})`,
    );
  }

  const files = await collectGitTextFiles(repoRoot);
  const sections: string[] = [];
  const fileManifest: Array<{ path: string; uri: string; bytes: number }> = [];

  for (const relativePath of files) {
    const absolutePath = path.join(repoRoot, relativePath);
    const file = Bun.file(absolutePath);
    const text = await file.text();
    const uri = `repo://${relativePath}`;
    fileManifest.push({
      path: relativePath,
      uri,
      bytes: Buffer.byteLength(text, "utf8"),
    });
    const ext = path.extname(relativePath).slice(1);
    const body =
      ext === "md" || ext === "markdown"
        ? text.trim()
        : `\`\`\`${ext || "text"}\n${text.trim()}\n\`\`\``;
    sections.push(`## ${relativePath}\n\nSource: \`${uri}\`\n\n${body}`);
  }

  const markdown =
    sections.length > 0
      ? `# Repository: ${input.name}\n\n${sections.join("\n\n")}`
      : `# Repository: ${input.name}\n\nNo readable text or code files were discovered.`;

  return {
    markdown,
    pages: [{ page_number: 1, text: markdown }],
    contentHash: sha256(markdown),
    uri: repoTarget,
    mimeType: "text/markdown",
    metadata: {
      repoRoot,
      isLocal,
      ...(branch ? { branch } : {}),
      fileCount: fileManifest.length,
      files: fileManifest.map((item) => item.path),
      repoUris: fileManifest.map((item) => item.uri),
      char_count: markdown.length,
      page_count: 1,
      parser: "git-connector",
    },
  };
}

async function cloneOrUpdateGitRepo(
  repoUrl: string,
  targetDir: string,
  branch?: string,
): Promise<void> {
  await mkdir(path.dirname(targetDir), { recursive: true });
  const gitDir = path.join(targetDir, ".git");
  const exists = await access(gitDir)
    .then(() => true)
    .catch(() => false);

  try {
    if (exists) {
      await execFileAsync("git", ["fetch", "--depth", "1", "origin"], {
        cwd: targetDir,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        timeout: 60_000,
      });
      await execFileAsync("git", ["reset", "--hard", "FETCH_HEAD"], {
        cwd: targetDir,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        timeout: 30_000,
      });
      return;
    }

    const args = ["-c", "protocol.file.allow=never", "clone", "--depth", "1"];
    if (branch) {
      args.push("--branch", branch);
    }
    args.push("--", repoUrl, targetDir);
    await execFileAsync("git", args, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      timeout: 60_000,
    });
  } catch (error) {
    throw badRequest(
      `Failed to clone/sync git repository ${repoUrl}: ${errorMessage(error)}`,
    );
  }
}

async function collectGitTextFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    if (results.length >= MAX_GIT_FILES) return;
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= MAX_GIT_FILES) break;
      if (entry.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (SKIPPED_GIT_DIRS.has(entry.name) || entry.name.startsWith(".")) {
          continue;
        }
        await walk(abs, rel);
        continue;
      }

      if (!entry.isFile()) continue;
      if (SKIPPED_GIT_FILES.has(entry.name.toLowerCase())) continue;

      const info = await stat(abs);
      if (info.size === 0 || info.size > MAX_GIT_FILE_BYTES) continue;

      const sample = new Uint8Array(
        await Bun.file(abs).slice(0, 1024).arrayBuffer(),
      );
      if (sample.includes(0)) continue;

      results.push(rel);
    }
  }

  await walk(rootDir, "");
  return results;
}

async function fetchFeishuSource(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  let accessToken =
    stringFromConfig(input.config, "accessToken") ??
    stringFromConfig(input.config, "token") ??
    process.env.FEISHU_ACCESS_TOKEN;

  const appId =
    stringFromConfig(input.config, "appId") ?? process.env.FEISHU_APP_ID;
  const appSecret =
    stringFromConfig(input.config, "appSecret") ??
    process.env.FEISHU_APP_SECRET;

  const documentId =
    stringFromConfig(input.config, "documentId") ??
    stringFromConfig(input.config, "docId") ??
    extractFeishuDocId(input.uri);

  if (!documentId) {
    throw badRequest(
      "Feishu connector requires config.documentId (or a Feishu docx/wiki URL in uri).",
    );
  }

  if (!accessToken) {
    if (!appId || !appSecret) {
      throw badRequest(
        "Feishu connector credentials missing: provide config.accessToken (or config.appId + config.appSecret / FEISHU_APP_ID + FEISHU_APP_SECRET).",
      );
    }
    const tokenRes = await fetch(
      "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!tokenRes.ok) {
      throw badRequest(
        `Feishu authentication failed (HTTP ${tokenRes.status}).`,
      );
    }
    const tokenBody = (await tokenRes.json()) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
    };
    if (tokenBody.code !== 0 || !tokenBody.tenant_access_token) {
      throw badRequest(
        `Feishu authentication error: ${tokenBody.msg ?? "missing tenant_access_token"}`,
      );
    }
    accessToken = tokenBody.tenant_access_token;
  }

  const docRes = await fetch(
    `https://open.feishu.cn/open-apis/docx/v1/documents/${encodeURIComponent(documentId)}/raw_content`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!docRes.ok) {
    throw badRequest(
      `Failed to fetch Feishu document ${documentId} (HTTP ${docRes.status}).`,
    );
  }
  const payload = (await docRes.json()) as {
    code?: number;
    msg?: string;
    data?: { content?: string };
  };
  if (payload.code !== 0 || typeof payload.data?.content !== "string") {
    throw badRequest(
      `Feishu API returned an error for ${documentId}: ${payload.msg ?? "empty content"}`,
    );
  }

  const markdown = `# ${input.name}\n\n${payload.data.content.trim()}`;
  return {
    markdown,
    pages: [{ page_number: 1, text: markdown }],
    contentHash: sha256(markdown),
    uri: input.uri ?? `feishu://docx/${documentId}`,
    mimeType: "text/markdown",
    metadata: {
      provider: "feishu",
      documentId,
      char_count: markdown.length,
      page_count: 1,
      parser: "feishu-connector",
    },
  };
}

async function fetchNotionSource(
  input: ConnectorFetchInput,
): Promise<ConnectorFetchResult> {
  const token =
    stringFromConfig(input.config, "token") ??
    stringFromConfig(input.config, "apiKey") ??
    process.env.NOTION_API_KEY;
  if (!token) {
    throw badRequest(
      "Notion connector credentials missing: provide config.token / config.apiKey or set NOTION_API_KEY.",
    );
  }

  const pageId =
    stringFromConfig(input.config, "pageId") ?? extractNotionPageId(input.uri);
  if (!pageId) {
    throw badRequest(
      "Notion connector requires config.pageId (or a Notion page URL in uri).",
    );
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    "Notion-Version": "2022-06-28",
  };

  const blocksRes = await fetch(
    `https://api.notion.com/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=100`,
    {
      headers,
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!blocksRes.ok) {
    throw badRequest(
      `Failed to fetch Notion page ${pageId} (HTTP ${blocksRes.status}).`,
    );
  }

  const data = (await blocksRes.json()) as {
    results?: Array<Record<string, unknown>>;
  };
  const renderedBlocks = (data.results ?? [])
    .map(renderNotionBlock)
    .filter(Boolean);
  const markdown = `# ${input.name}\n\n${renderedBlocks.join("\n\n")}`.trim();

  return {
    markdown,
    pages: [{ page_number: 1, text: markdown }],
    contentHash: sha256(markdown),
    uri: input.uri ?? `notion://page/${pageId}`,
    mimeType: "text/markdown",
    metadata: {
      provider: "notion",
      pageId,
      blockCount: renderedBlocks.length,
      char_count: markdown.length,
      page_count: 1,
      parser: "notion-connector",
    },
  };
}

function renderNotionBlock(block: Record<string, unknown>): string {
  const type = typeof block.type === "string" ? block.type : "";
  const content = block[type];
  if (typeof content !== "object" || content === null) return "";
  const richText = (content as { rich_text?: unknown }).rich_text;
  const text = Array.isArray(richText)
    ? (richText as unknown[])
        .map((item): string => {
          if (
            typeof item === "object" &&
            item !== null &&
            "plain_text" in item
          ) {
            const plain = (item as { plain_text?: unknown }).plain_text;
            return typeof plain === "string" ? plain : "";
          }
          return "";
        })
        .join("")
        .trim()
    : "";
  if (!text) return "";

  switch (type) {
    case "heading_1":
      return `# ${text}`;
    case "heading_2":
      return `## ${text}`;
    case "heading_3":
      return `### ${text}`;
    case "bulleted_list_item":
      return `- ${text}`;
    case "numbered_list_item":
      return `1. ${text}`;
    case "quote":
    case "callout":
      return `> ${text}`;
    case "code": {
      const lang =
        "language" in content && typeof content.language === "string"
          ? content.language
          : "";
      return `\`\`\`${lang}\n${text}\n\`\`\``;
    }
    default:
      return text;
  }
}

function extractFeishuDocId(uri?: string): string | undefined {
  if (!uri) return undefined;
  const match = /\/(?:docx|docs|wiki)\/([A-Za-z0-9_-]+)/u.exec(uri);
  return match?.[1];
}

function extractNotionPageId(uri?: string): string | undefined {
  if (!uri) return undefined;
  const match =
    /([0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/u.exec(
      uri,
    );
  return match?.[1];
}

function stringFromConfig(
  config: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function sha256(content: string): string {
  return new Bun.CryptoHasher("sha256").update(content).digest("hex");
}
