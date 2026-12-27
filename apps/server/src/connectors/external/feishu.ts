import {
  type ConnectorPluginManifest,
  type ExternalResourceItem,
  type FeishuSyncConfig,
  FeishuSyncConfigSchema,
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
} from "./plugin.js";

const FEISHU_DEFAULT_BASE_URL = "https://open.feishu.cn";
const LARK_DEFAULT_BASE_URL = "https://open.larksuite.com";
const MAX_DOCS_PER_SYNC = 200;
const FETCH_CONCURRENCY = 6;

interface FeishuApiResponse<T = unknown> {
  code?: number;
  msg?: string;
  data?: T;
  tenant_access_token?: string;
  expire?: number;
}

interface FeishuWikiSpace {
  space_id?: string;
  name?: string;
  description?: string;
}

interface FeishuWikiNode {
  space_id?: string;
  node_token?: string;
  obj_token?: string;
  obj_type?: string;
  parent_node_token?: string;
  has_child?: boolean;
  title?: string;
  obj_edit_time?: string;
  node_edit_time?: string;
}

interface FeishuDriveFile {
  token?: string;
  name?: string;
  type?: string;
  url?: string;
  modified_time?: string;
}

interface FeishuTextElement {
  text_run?: {
    content?: string;
    text_element_style?: {
      bold?: boolean;
      italic?: boolean;
      strikethrough?: boolean;
      inline_code?: boolean;
      link?: { url?: string };
    };
  };
  mention_doc?: { title?: string; url?: string; token?: string };
  mention_user?: { user_id?: string };
  equation?: { content?: string };
}

interface FeishuTextBody {
  elements?: FeishuTextElement[];
  style?: { language?: number; done?: boolean };
}

interface FeishuDocxBlock {
  block_id?: string;
  parent_id?: string;
  children?: string[];
  block_type?: number;
  page?: FeishuTextBody;
  text?: FeishuTextBody;
  heading1?: FeishuTextBody;
  heading2?: FeishuTextBody;
  heading3?: FeishuTextBody;
  heading4?: FeishuTextBody;
  heading5?: FeishuTextBody;
  heading6?: FeishuTextBody;
  heading7?: FeishuTextBody;
  heading8?: FeishuTextBody;
  heading9?: FeishuTextBody;
  bullet?: FeishuTextBody;
  ordered?: FeishuTextBody;
  code?: FeishuTextBody;
  quote?: FeishuTextBody;
  todo?: FeishuTextBody;
  callout?: { emoji_id?: string };
  table?: {
    cells?: string[];
    property?: { row_size?: number; column_size?: number };
  };
}

interface FeishuDocCandidate {
  externalUri: string;
  docId: string;
  title: string;
  editTime: string;
  metadata: Record<string, unknown>;
}

const FEISHU_CODE_LANGUAGES: Record<number, string> = {
  1: "plaintext",
  7: "bash",
  10: "c",
  12: "cpp",
  15: "css",
  22: "go",
  24: "html",
  29: "java",
  30: "javascript",
  31: "json",
  39: "markdown",
  49: "python",
  53: "rust",
  56: "sql",
  63: "typescript",
  67: "yaml",
};

function renderElements(elements?: readonly FeishuTextElement[]): string {
  if (!elements || elements.length === 0) return "";
  return elements
    .map((el) => {
      if (el.text_run) {
        let text = el.text_run.content ?? "";
        const style = el.text_run.text_element_style;
        if (style?.inline_code && text.trim()) text = `\`${text}\``;
        if (style?.bold && text.trim()) text = `**${text}**`;
        if (style?.italic && text.trim()) text = `*${text}*`;
        if (style?.strikethrough && text.trim()) text = `~~${text}~~`;
        if (style?.link?.url) {
          let href = style.link.url;
          try {
            href = decodeURIComponent(href);
          } catch {
            // Keep original link when already decoded
          }
          text = `[${text || href}](${href})`;
        }
        return text;
      }
      if (el.mention_doc) {
        const label = el.mention_doc.title ?? el.mention_doc.token ?? "doc";
        return el.mention_doc.url ? `[${label}](${el.mention_doc.url})` : label;
      }
      if (el.mention_user) {
        return `@${el.mention_user.user_id ?? "member"}`;
      }
      if (el.equation?.content) {
        return `$${el.equation.content}$`;
      }
      return "";
    })
    .join("");
}

function getHeadingBody(
  block: FeishuDocxBlock,
): { level: number; body?: FeishuTextBody } | null {
  switch (block.block_type) {
    case 3:
      return { level: 1, body: block.heading1 };
    case 4:
      return { level: 2, body: block.heading2 };
    case 5:
      return { level: 3, body: block.heading3 };
    case 6:
      return { level: 4, body: block.heading4 };
    case 7:
      return { level: 5, body: block.heading5 };
    case 8:
      return { level: 6, body: block.heading6 };
    case 9:
      return { level: 6, body: block.heading7 };
    case 10:
      return { level: 6, body: block.heading8 };
    case 11:
      return { level: 6, body: block.heading9 };
    default:
      return null;
  }
}

export function convertFeishuBlocksToMarkdown(
  blocks: readonly FeishuDocxBlock[],
  fallbackTitle?: string,
): string {
  const byId = new Map<string, FeishuDocxBlock>();
  for (const block of blocks) {
    if (block.block_id) byId.set(block.block_id, block);
  }

  const consumed = new Set<string>();
  const markDescendants = (blockId: string, seen = new Set<string>()) => {
    if (seen.has(blockId)) return;
    seen.add(blockId);
    const node = byId.get(blockId);
    if (!node) return;
    for (const childId of node.children ?? []) {
      consumed.add(childId);
      markDescendants(childId, seen);
    }
  };

  for (const block of blocks) {
    if (
      block.block_id &&
      (block.block_type === 19 ||
        block.block_type === 31 ||
        block.block_type === 34)
    ) {
      markDescendants(block.block_id);
    }
  }

  const renderSubtreeInline = (blockId: string): string => {
    const node = byId.get(blockId);
    if (!node) return "";
    const parts: string[] = [];
    const text = renderBlock(node, true);
    if (text) parts.push(text);
    for (const childId of node.children ?? []) {
      const childText = renderSubtreeInline(childId);
      if (childText) parts.push(childText);
    }
    return parts.join(" ").replace(/\s+/gu, " ").trim();
  };

  let orderedCounter = 0;
  let lastOrderedParent = "";

  const renderBlock = (block: FeishuDocxBlock, compact = false): string => {
    const type = block.block_type ?? 0;
    if (type !== 13) {
      orderedCounter = 0;
      lastOrderedParent = "";
    }

    if (type === 1) {
      const title = renderElements(block.page?.elements).trim();
      return title ? `# ${title}` : "";
    }

    const heading = getHeadingBody(block);
    if (heading) {
      const text = renderElements(heading.body?.elements).trim();
      return text
        ? compact
          ? text
          : `${"#".repeat(heading.level)} ${text}`
        : "";
    }

    if (type === 2) {
      return renderElements(block.text?.elements).trim();
    }
    if (type === 12) {
      const text = renderElements(block.bullet?.elements).trim();
      return text ? `- ${text}` : "";
    }
    if (type === 13) {
      const parent = block.parent_id ?? "";
      orderedCounter = parent === lastOrderedParent ? orderedCounter + 1 : 1;
      lastOrderedParent = parent;
      const text = renderElements(block.ordered?.elements).trim();
      return text ? `${orderedCounter}. ${text}` : "";
    }
    if (type === 14) {
      const langId = block.code?.style?.language ?? 1;
      const lang = FEISHU_CODE_LANGUAGES[langId] ?? "";
      const code = renderElements(block.code?.elements);
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    if (type === 15) {
      const text = renderElements(block.quote?.elements).trim();
      return text ? `> ${text}` : "";
    }
    if (type === 17) {
      const done = Boolean(block.todo?.style?.done);
      const text = renderElements(block.todo?.elements).trim();
      return text ? `- [${done ? "x" : " "}] ${text}` : "";
    }
    if (type === 19 || type === 34) {
      const lines = (block.children ?? [])
        .map((childId) => {
          const child = byId.get(childId);
          return child ? renderBlock(child) : "";
        })
        .filter(Boolean)
        .flatMap((chunk) => chunk.split("\n"))
        .map((line) => `> ${line}`);
      return lines.join("\n");
    }
    if (type === 22) {
      return "---";
    }
    if (type === 31 && block.table) {
      const rows = block.table.property?.row_size ?? 0;
      const cols = block.table.property?.column_size ?? 0;
      const cellIds = block.table.cells ?? [];
      if (rows <= 0 || cols <= 0 || cellIds.length === 0) return "";
      const matrix: string[][] = [];
      for (let r = 0; r < rows; r += 1) {
        const row: string[] = [];
        for (let c = 0; c < cols; c += 1) {
          const cellId = cellIds[r * cols + c];
          const text = cellId
            ? renderSubtreeInline(cellId).replace(/\|/gu, "\\|")
            : "";
          row.push(text);
        }
        matrix.push(row);
      }
      const header = `| ${matrix[0]!.join(" | ")} |`;
      const divider = `| ${matrix[0]!.map(() => "---").join(" | ")} |`;
      const bodyRows = matrix.slice(1).map((row) => `| ${row.join(" | ")} |`);
      return [header, divider, ...bodyRows].join("\n");
    }
    return "";
  };

  const sections: string[] = [];
  for (const block of blocks) {
    if (block.block_id && consumed.has(block.block_id)) continue;
    const rendered = renderBlock(block);
    if (rendered) sections.push(rendered);
  }

  let markdown = sections.join("\n\n").trim();
  if (!markdown && fallbackTitle) {
    markdown = `# ${fallbackTitle}`;
  }
  return markdown ? `${markdown}\n` : "";
}

async function resolveAccessToken(
  baseUrl: string,
  config: FeishuSyncConfig,
): Promise<string> {
  if (config.accessToken?.trim()) {
    return config.accessToken.trim();
  }
  if (!config.appId?.trim() || !config.appSecret?.trim()) {
    throw new Error(
      "Provide either accessToken or both appId and appSecret for Feishu/Lark authentication.",
    );
  }
  const { data } = await fetchJson<FeishuApiResponse>(
    `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: config.appId.trim(),
        app_secret: config.appSecret.trim(),
      }),
    },
  );
  if ((data.code ?? 0) !== 0 || !data.tenant_access_token) {
    throw new Error(
      `Feishu auth failed (code=${String(data.code ?? -1)}): ${data.msg ?? "unknown error"}`,
    );
  }
  return data.tenant_access_token;
}

async function feishuGet<T>(
  baseUrl: string,
  token: string,
  endpoint: string,
): Promise<T> {
  const { data } = await fetchJson<FeishuApiResponse<T>>(
    `${baseUrl}${endpoint}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    },
  );
  if ((data.code ?? 0) !== 0) {
    throw new Error(
      `Feishu API ${endpoint} failed (code=${String(data.code)}): ${data.msg ?? "unknown error"}`,
    );
  }
  if (data.data === undefined) {
    throw new Error(`Feishu API ${endpoint} returned empty data.`);
  }
  return data.data;
}

async function listWikiNodesRecursive(
  baseUrl: string,
  token: string,
  spaceId: string,
  parentNodeToken?: string,
  visited = new Set<string>(),
  state: { truncated: boolean; count: number } = { truncated: false, count: 0 },
): Promise<FeishuWikiNode[]> {
  const results: FeishuWikiNode[] = [];
  let pageToken = "";

  for (let hop = 0; hop < 50; hop += 1) {
    const params = new URLSearchParams({ page_size: "50" });
    if (parentNodeToken) params.set("parent_node_token", parentNodeToken);
    if (pageToken) params.set("page_token", pageToken);

    const data = await feishuGet<{
      items?: FeishuWikiNode[];
      has_more?: boolean;
      page_token?: string;
    }>(
      baseUrl,
      token,
      `/open-apis/wiki/v2/spaces/${encodeURIComponent(spaceId)}/nodes?${params.toString()}`,
    );

    const items = data.items ?? [];
    for (const node of items) {
      const nodeToken = node.node_token ?? "";
      if (!nodeToken || visited.has(nodeToken)) continue;
      visited.add(nodeToken);
      state.count += 1;
      if (state.count > MAX_DOCS_PER_SYNC) {
        state.truncated = true;
      }
      results.push(node);
      if (node.has_child && state.count <= MAX_DOCS_PER_SYNC) {
        const children = await listWikiNodesRecursive(
          baseUrl,
          token,
          spaceId,
          nodeToken,
          visited,
          state,
        );
        results.push(...children);
      }
      if (state.count > MAX_DOCS_PER_SYNC) {
        state.truncated = true;
        break;
      }
    }

    if (state.count > MAX_DOCS_PER_SYNC) {
      if (data.has_more) state.truncated = true;
      break;
    }
    if (!data.has_more || !data.page_token) {
      break;
    }
    pageToken = data.page_token;
  }

  return results;
}

async function listDriveFilesRecursive(
  baseUrl: string,
  token: string,
  folderToken: string,
  visited = new Set<string>(),
  state: { truncated: boolean; count: number } = { truncated: false, count: 0 },
): Promise<FeishuDriveFile[]> {
  if (visited.has(folderToken)) return [];
  visited.add(folderToken);

  const results: FeishuDriveFile[] = [];
  let pageToken = "";

  for (let hop = 0; hop < 50; hop += 1) {
    const params = new URLSearchParams({
      folder_token: folderToken,
      page_size: "50",
    });
    if (pageToken) params.set("page_token", pageToken);

    const data = await feishuGet<{
      files?: FeishuDriveFile[];
      has_more?: boolean;
      next_page_token?: string;
    }>(baseUrl, token, `/open-apis/drive/v1/files?${params.toString()}`);

    for (const file of data.files ?? []) {
      if (!file.token) continue;
      if (file.type === "folder") {
        if (state.count <= MAX_DOCS_PER_SYNC) {
          const children = await listDriveFilesRecursive(
            baseUrl,
            token,
            file.token,
            visited,
            state,
          );
          results.push(...children);
        }
      } else {
        state.count += 1;
        if (state.count > MAX_DOCS_PER_SYNC) {
          state.truncated = true;
        }
        results.push(file);
      }
      if (state.count > MAX_DOCS_PER_SYNC) {
        state.truncated = true;
        break;
      }
    }

    if (state.count > MAX_DOCS_PER_SYNC) {
      if (data.has_more) state.truncated = true;
      break;
    }
    if (!data.has_more || !data.next_page_token) {
      break;
    }
    pageToken = data.next_page_token;
  }

  return results;
}

async function fetchDocxMarkdown(
  baseUrl: string,
  token: string,
  docId: string,
  fallbackTitle: string,
): Promise<string> {
  try {
    const allBlocks: FeishuDocxBlock[] = [];
    let pageToken = "";
    for (let hop = 0; hop < 30; hop += 1) {
      const params = new URLSearchParams({ page_size: "500" });
      if (pageToken) params.set("page_token", pageToken);
      const data = await feishuGet<{
        items?: FeishuDocxBlock[];
        has_more?: boolean;
        page_token?: string;
      }>(
        baseUrl,
        token,
        `/open-apis/docx/v1/documents/${encodeURIComponent(docId)}/blocks?${params.toString()}`,
      );
      allBlocks.push(...(data.items ?? []));
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    if (allBlocks.length > 0) {
      const md = convertFeishuBlocksToMarkdown(allBlocks, fallbackTitle);
      if (md.trim()) return md;
    }
  } catch {
    // Fallback to raw_content endpoint when blocks API is unavailable
  }

  const rawData = await feishuGet<{ content?: string }>(
    baseUrl,
    token,
    `/open-apis/docx/v1/documents/${encodeURIComponent(docId)}/raw_content`,
  );
  const raw = (rawData.content ?? "").trim();
  return raw ? `${raw}\n` : `# ${fallbackTitle}\n`;
}

function createFeishuConnectorPlugin(
  variant: "feishu" | "lark",
): ConnectorPlugin<FeishuSyncConfig> {
  const defaultBaseUrl =
    variant === "lark" ? LARK_DEFAULT_BASE_URL : FEISHU_DEFAULT_BASE_URL;
  const displayName = variant === "lark" ? "Lark" : "Feishu (飞书)";

  const manifest: ConnectorPluginManifest = {
    id: variant,
    name: displayName,
    description:
      variant === "lark"
        ? "Sync Lark Wiki spaces, Drive folders, and Docx documents into OKF v0.3 knowledge bases."
        : "Sync Feishu Wiki spaces, Drive folders, and Docx documents into OKF v0.3 knowledge bases.",
    category: "docs",
    uriScheme: variant,
    capabilities: {
      incremental: true,
      browse: true,
      deletions: true,
      webhook: false,
    },
    configFields: [
      {
        key: "appId",
        label: "App ID",
        type: "text",
        required: false,
        group: "auth",
        placeholder: "cli_a1b2c3d4...",
        helpText: "Required unless a static accessToken is supplied.",
      },
      {
        key: "appSecret",
        label: "App Secret",
        type: "secret",
        required: false,
        group: "auth",
        placeholder: "App Secret",
      },
      {
        key: "accessToken",
        label: "Tenant / User Access Token",
        type: "secret",
        required: false,
        group: "auth",
        placeholder: "t-...",
        helpText: "Optional direct Bearer token instead of App ID/Secret.",
      },
      {
        key: "spaceId",
        label: "Wiki Space ID",
        type: "text",
        required: false,
        group: "scope",
        placeholder: "7321...",
      },
      {
        key: "folderToken",
        label: "Drive Folder Token",
        type: "text",
        required: false,
        group: "scope",
        placeholder: "fldcn...",
      },
      {
        key: "documentIds",
        label: "Specific Document IDs",
        type: "string-list",
        required: false,
        group: "scope",
        placeholder: "doxcn1..., doxcn2...",
      },
      {
        key: "baseUrl",
        label: "Open API Base URL",
        type: "url",
        required: false,
        group: "advanced",
        placeholder: defaultBaseUrl,
        defaultValue: defaultBaseUrl,
      },
    ],
  };

  return {
    manifest,

    validateConfig(raw) {
      const parsed = FeishuSyncConfigSchema.parse(raw);
      const hasToken = Boolean(parsed.accessToken?.trim());
      const hasAppCreds = Boolean(
        parsed.appId?.trim() && parsed.appSecret?.trim(),
      );
      if (!hasToken && !hasAppCreds) {
        throw new Error(
          `${displayName} requires either accessToken or both appId and appSecret.`,
        );
      }
      return {
        ...parsed,
        baseUrl: normalizeBaseUrl(parsed.baseUrl, defaultBaseUrl),
      };
    },

    maskConfig(config): SyncConnectionConfigSummary {
      return {
        baseUrl: normalizeBaseUrl(config.baseUrl, defaultBaseUrl),
        ...(config.appId ? { appId: config.appId } : {}),
        ...(config.spaceId ? { spaceId: config.spaceId } : {}),
        ...(config.folderToken ? { folderToken: config.folderToken } : {}),
        ...(config.documentIds ? { documentIds: config.documentIds } : {}),
        hasToken: Boolean(config.accessToken?.trim()),
        hasAppSecret: Boolean(config.appSecret?.trim()),
      };
    },

    async testConnection(config): Promise<TestSyncConnectionResponse> {
      const baseUrl = normalizeBaseUrl(config.baseUrl, defaultBaseUrl);
      const token = await resolveAccessToken(baseUrl, config);

      if (config.spaceId) {
        const data = await feishuGet<{ items?: FeishuWikiNode[] }>(
          baseUrl,
          token,
          `/open-apis/wiki/v2/spaces/${encodeURIComponent(config.spaceId)}/nodes?page_size=5`,
        );
        return {
          ok: true,
          message: `Connected to ${displayName} Wiki space ${config.spaceId}`,
          details: { sampleNodeCount: (data.items ?? []).length },
        };
      }
      if (config.folderToken) {
        const data = await feishuGet<{ files?: FeishuDriveFile[] }>(
          baseUrl,
          token,
          `/open-apis/drive/v1/files?folder_token=${encodeURIComponent(config.folderToken)}&page_size=5`,
        );
        return {
          ok: true,
          message: `Connected to ${displayName} Drive folder ${config.folderToken}`,
          details: { sampleFileCount: (data.files ?? []).length },
        };
      }
      const data = await feishuGet<{ items?: FeishuWikiSpace[] }>(
        baseUrl,
        token,
        "/open-apis/wiki/v2/spaces?page_size=50",
      );
      const items = data.items ?? [];
      return {
        ok: true,
        message: `Authenticated with ${displayName} Open API`,
        details: {
          visibleSpaces: items.length,
          spaces: items
            .filter((space) => Boolean(space.space_id))
            .map((space) => ({
              id: space.space_id ?? "",
              name: space.name ?? space.space_id ?? "",
            })),
        },
      };
    },

    async listResources(config, parentId): Promise<ExternalResourceItem[]> {
      const baseUrl = normalizeBaseUrl(config.baseUrl, defaultBaseUrl);
      const token = await resolveAccessToken(baseUrl, config);

      if (config.folderToken && !config.spaceId) {
        const folder = parentId ?? config.folderToken;
        const data = await feishuGet<{ files?: FeishuDriveFile[] }>(
          baseUrl,
          token,
          `/open-apis/drive/v1/files?folder_token=${encodeURIComponent(folder)}&page_size=50`,
        );
        return (data.files ?? [])
          .filter((file) => Boolean(file.token))
          .map((file) => ({
            id: file.token ?? "",
            name: file.name ?? file.token ?? "",
            path: file.name ?? file.token ?? "",
            kind:
              file.type === "folder"
                ? "folder"
                : file.type === "docx" || file.type === "doc"
                  ? "doc"
                  : "file",
            ...(file.url ? { url: file.url } : {}),
            ...(file.modified_time ? { updatedAt: file.modified_time } : {}),
          }));
      }

      if (config.spaceId) {
        const params = new URLSearchParams({ page_size: "50" });
        if (parentId) params.set("parent_node_token", parentId);
        const data = await feishuGet<{ items?: FeishuWikiNode[] }>(
          baseUrl,
          token,
          `/open-apis/wiki/v2/spaces/${encodeURIComponent(config.spaceId)}/nodes?${params.toString()}`,
        );
        return (data.items ?? [])
          .filter((node) => Boolean(node.node_token))
          .map((node) => ({
            id: node.node_token ?? "",
            name: node.title ?? node.node_token ?? "",
            path: `${config.spaceId}/${node.node_token ?? ""}`,
            kind: node.has_child ? "folder" : "doc",
            ...(node.obj_edit_time ? { updatedAt: node.obj_edit_time } : {}),
          }));
      }

      const data = await feishuGet<{ items?: FeishuWikiSpace[] }>(
        baseUrl,
        token,
        "/open-apis/wiki/v2/spaces?page_size=50",
      );
      return (data.items ?? [])
        .filter((space) => Boolean(space.space_id))
        .map((space) => ({
          id: space.space_id ?? "",
          name: space.name ?? space.space_id ?? "",
          path: space.space_id ?? "",
          kind: "space",
        }));
    },

    async fetchChanges(
      config,
      cursor,
      syncMode: SyncMode,
    ): Promise<ExternalFetchResult> {
      const baseUrl = normalizeBaseUrl(config.baseUrl, defaultBaseUrl);
      const token = await resolveAccessToken(baseUrl, config);

      const candidates: FeishuDocCandidate[] = [];
      const discoveryState = { truncated: false, count: 0 };

      if (config.spaceId) {
        const nodes = await listWikiNodesRecursive(
          baseUrl,
          token,
          config.spaceId,
          undefined,
          new Set<string>(),
          discoveryState,
        );
        for (const node of nodes) {
          if (!node.node_token || !node.obj_token) continue;
          const objType = (node.obj_type ?? "docx").toLowerCase();
          if (objType !== "docx" && objType !== "doc") continue;
          const spaceId = node.space_id ?? config.spaceId;
          candidates.push({
            externalUri: `${variant}://${spaceId}/${node.node_token}`,
            docId: node.obj_token,
            title: node.title?.trim() || node.node_token,
            editTime: node.obj_edit_time ?? node.node_edit_time ?? "",
            metadata: {
              provider: variant,
              spaceId,
              nodeToken: node.node_token,
              objToken: node.obj_token,
              objType,
            },
          });
        }
      }

      if (config.folderToken) {
        const files = await listDriveFilesRecursive(
          baseUrl,
          token,
          config.folderToken,
          new Set<string>(),
          discoveryState,
        );
        for (const file of files) {
          if (!file.token) continue;
          const fileType = (file.type ?? "docx").toLowerCase();
          if (fileType !== "docx" && fileType !== "doc") continue;
          candidates.push({
            externalUri: `${variant}://drive/${file.token}`,
            docId: file.token,
            title: file.name?.trim() || file.token,
            editTime: file.modified_time ?? "",
            metadata: {
              provider: variant,
              folderToken: config.folderToken,
              fileToken: file.token,
              fileType,
              ...(file.url ? { url: file.url } : {}),
            },
          });
        }
      }

      const explicitDocIds = (config.documentIds ?? [])
        .map((docId) => docId.trim())
        .filter(Boolean);
      const explicitCandidates = await mapWithConcurrency(
        explicitDocIds,
        FETCH_CONCURRENCY,
        async (cleanDocId): Promise<FeishuDocCandidate> => {
          let title = cleanDocId;
          let revision = "";
          const meta = await feishuGet<{
            document?: { title?: string; revision_id?: number };
          }>(
            baseUrl,
            token,
            `/open-apis/docx/v1/documents/${encodeURIComponent(cleanDocId)}`,
          ).catch(() => null);
          if (meta?.document?.title) title = meta.document.title;
          if (meta?.document?.revision_id !== undefined) {
            revision = String(meta.document.revision_id);
          }
          return {
            externalUri: `${variant}://doc/${cleanDocId}`,
            docId: cleanDocId,
            title,
            editTime: revision,
            metadata: {
              provider: variant,
              docId: cleanDocId,
            },
          };
        },
      );
      candidates.push(...explicitCandidates);

      const prevItems: Record<
        string,
        { editTime: string; contentHash?: string }
      > = {};
      if (cursor && isRecord(cursor.items)) {
        for (const [uri, rawEntry] of Object.entries(cursor.items)) {
          if (isRecord(rawEntry) && typeof rawEntry.editTime === "string") {
            prevItems[uri] = {
              editTime: rawEntry.editTime,
              ...(typeof rawEntry.contentHash === "string"
                ? { contentHash: rawEntry.contentHash }
                : {}),
            };
          }
        }
      }

      const added: ExternalSyncItem[] = [];
      const updated: ExternalSyncItem[] = [];
      const deleted: string[] = [];
      let skipped = 0;
      const nextItems: Record<
        string,
        { editTime: string; contentHash?: string }
      > = {};

      const totalDiscovered = candidates.length;
      const truncated =
        discoveryState.truncated || totalDiscovered > MAX_DOCS_PER_SYNC;
      const selectedCandidates = candidates.slice(0, MAX_DOCS_PER_SYNC);
      const toFetch: Array<{
        candidate: FeishuDocCandidate;
        prev?: { editTime: string; contentHash?: string };
      }> = [];

      for (const candidate of selectedCandidates) {
        const prev = prevItems[candidate.externalUri];
        if (
          syncMode === "incremental" &&
          prev &&
          candidate.editTime &&
          prev.editTime === candidate.editTime
        ) {
          nextItems[candidate.externalUri] = prev;
          skipped += 1;
          continue;
        }
        toFetch.push({ candidate, prev });
      }

      const fetchedDocs = await mapWithConcurrency(
        toFetch,
        FETCH_CONCURRENCY,
        async ({ candidate, prev }) => {
          const markdown = await fetchDocxMarkdown(
            baseUrl,
            token,
            candidate.docId,
            candidate.title,
          );
          return {
            candidate,
            prev,
            markdown,
            contentHash: hashContent(markdown),
          };
        },
      );

      for (const { candidate, prev, markdown, contentHash } of fetchedDocs) {
        if (
          syncMode === "incremental" &&
          prev &&
          prev.contentHash === contentHash
        ) {
          nextItems[candidate.externalUri] = {
            editTime: candidate.editTime,
            contentHash,
          };
          skipped += 1;
          continue;
        }

        const safeName = candidate.title.replace(/[\\/]+/gu, "-");
        const item: ExternalSyncItem = {
          externalUri: candidate.externalUri,
          filename: safeName.toLowerCase().endsWith(".md")
            ? safeName
            : `${safeName}.md`,
          title: candidate.title,
          content: markdown,
          contentHash,
          ...(candidate.editTime ? { sourceVersion: candidate.editTime } : {}),
          mimeType: "text/markdown",
          metadata: candidate.metadata,
        };
        nextItems[candidate.externalUri] = {
          editTime: candidate.editTime,
          contentHash,
        };
        if (prev) {
          updated.push(item);
        } else {
          added.push(item);
        }
      }

      for (const prevUri of Object.keys(prevItems)) {
        if (!(prevUri in nextItems)) {
          deleted.push(prevUri);
        }
      }

      return {
        added,
        updated,
        deleted,
        skipped,
        nextCursor: { items: nextItems },
        truncated,
        totalDiscovered,
      };
    },
  };
}

export const feishuConnectorPlugin = createFeishuConnectorPlugin("feishu");
export const larkConnectorPlugin = createFeishuConnectorPlugin("lark");
