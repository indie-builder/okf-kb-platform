import path from "node:path";
import {
  DocreaderParseResponseSchema,
  type DocreaderParseResponse,
} from "@okf-kb/shared";
import { formatTraceparent, getRequestContext } from "../lib/context.js";
import { AppError, badRequest } from "../services/errors.js";

const INLINE_TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".text",
  ".json",
  ".yaml",
  ".yml",
  ".html",
  ".htm",
  ".csv",
  ".tsv",
  ".xml",
  ".toml",
  ".ini",
  ".env",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".css",
  ".scss",
  ".vue",
  ".svelte",
  ".dockerfile",
]);

export interface ParseDocumentInput {
  filename: string;
  content: Uint8Array;
  mimeType?: string;
  requestId?: string;
}

export interface DocreaderRequestOptions {
  authToken?: string;
  timeoutMs?: number;
}

export async function parseDocumentWithDocreader(
  input: ParseDocumentInput,
  docreaderUrl?: string,
  options?: DocreaderRequestOptions,
): Promise<DocreaderParseResponse> {
  if (docreaderUrl) {
    const endpoint = `${docreaderUrl.replace(/\/+$/u, "")}/parse`;
    const traceCtx = getRequestContext();
    const requestId = input.requestId ?? traceCtx?.requestId;
    const traceparent = traceCtx
      ? formatTraceparent(traceCtx.traceId, traceCtx.spanId)
      : undefined;
    const authToken =
      options?.authToken?.trim() ||
      process.env.DOCREADER_AUTH_TOKEN?.trim() ||
      undefined;
    const rawTimeoutMs =
      options?.timeoutMs ?? Number(process.env.DOCREADER_TIMEOUT_MS);
    const timeoutMs =
      Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
        ? rawTimeoutMs
        : 120_000;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authToken ? { "X-Docreader-Token": authToken } : {}),
          ...(requestId ? { "X-Request-Id": requestId } : {}),
          ...(traceparent ? { traceparent } : {}),
        },
        body: JSON.stringify({
          filename: input.filename,
          content_base64: Buffer.from(input.content).toString("base64"),
          ...(input.mimeType ? { mime_type: input.mimeType } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        const json: unknown = await response.json();
        return DocreaderParseResponseSchema.parse(json);
      }
      if (response.status === 401 || response.status === 403) {
        const errBody = await response.text();
        throw new AppError(
          502,
          "bad_gateway",
          `Docreader authentication failed (${response.status}): ${errBody}`,
        );
      }
      if (response.status >= 400 && response.status < 500) {
        const errBody = await response.text();
        throw badRequest(
          `Docreader rejected ${input.filename} (${response.status}): ${errBody}`,
        );
      }
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
    }
  }

  return parseInlineFallback(input);
}

export function parseInlineFallback(
  input: ParseDocumentInput,
): DocreaderParseResponse {
  const ext = path.extname(input.filename).toLowerCase();
  const baseLower = path.basename(input.filename).toLowerCase();
  const mime = input.mimeType?.toLowerCase() ?? guessMimeType(ext);

  const isTextMime =
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("yaml") ||
    mime.includes("xml") ||
    mime.includes("csv") ||
    mime.includes("javascript") ||
    mime.includes("typescript");

  const isInlineSupported =
    INLINE_TEXT_EXTENSIONS.has(ext) ||
    baseLower === "dockerfile" ||
    baseLower === "makefile" ||
    baseLower === "readme" ||
    ext === "" ||
    isTextMime;

  if (!isInlineSupported) {
    throw badRequest(
      `Document format "${ext || mime}" requires the Docreader service (DOCREADER_URL), which is currently unavailable.`,
    );
  }

  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(
    input.content,
  );
  const markdown = formatInlineMarkdown(rawText, ext, mime);

  return {
    filename: input.filename,
    mime_type: mime,
    markdown,
    pages: [{ page_number: 1, text: markdown }],
    metadata: {
      page_count: 1,
      char_count: markdown.length,
      parser: "inline-fallback",
    },
  };
}

function formatInlineMarkdown(
  rawText: string,
  ext: string,
  mime: string,
): string {
  if (ext === ".html" || ext === ".htm" || mime.includes("text/html")) {
    return htmlToMarkdown(rawText);
  }
  if (ext === ".csv" || ext === ".tsv") {
    return csvToMarkdownTable(rawText, ext === ".tsv" ? "\t" : ",");
  }
  if (ext === ".json") {
    try {
      const pretty = JSON.stringify(JSON.parse(rawText), null, 2);
      return `\`\`\`json\n${pretty}\n\`\`\``;
    } catch {
      return rawText.trim();
    }
  }
  return rawText.replace(/\r\n/gu, "\n").trim();
}

export function htmlToMarkdown(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/giu, "")
    .replace(/<style[\s\S]*?<\/style>/giu, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/giu, "");

  const withHeadings = withoutScripts
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/giu, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/giu, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/giu, "\n### $1\n")
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/giu, "\n#### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/giu, "\n- $1")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/giu, "\n$1\n")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/giu, "`$1`")
    .replace(
      /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu,
      "[$2]($1)",
    );

  return decodeHtmlEntities(withHeadings.replace(/<[^>]+>/gu, " "))
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function csvToMarkdownTable(text: string, delimiter: string): string {
  const lines = text
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  const rows = lines
    .slice(0, 200)
    .map((line) =>
      line.split(delimiter).map((cell) => cell.trim().replaceAll("|", "\\|")),
    );
  const header = rows[0];
  const sep = header.map(() => "---");
  const body = rows.slice(1);
  return [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function guessMimeType(ext: string): string {
  switch (ext) {
    case ".md":
    case ".markdown":
      return "text/markdown";
    case ".html":
    case ".htm":
      return "text/html";
    case ".json":
      return "application/json";
    case ".yaml":
    case ".yml":
      return "application/yaml";
    case ".csv":
      return "text/csv";
    case ".xml":
      return "application/xml";
    default:
      return "text/plain";
  }
}
