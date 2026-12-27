import path from "node:path";
import {
  type DocreaderParseResponse,
  DocreaderParseResponseSchema,
} from "@okf-kb/shared";
import { formatTraceparent, getRequestContext } from "../lib/context.js";
import { AppError, badRequest } from "../services/errors.js";
import * as P from "./external/plugin.js";

const pairs = (s: string, sep = " "): P.Hdrs =>
  Object.fromEntries(s.split(sep).map((p) => p.split("=") as [string, string]));
const INLINE_EXTS = new Set(
  ".md .markdown .mdx .txt .text .json .yaml .yml .html .htm .csv .tsv .xml .toml .ini .env .ts .tsx .js .jsx .mjs .cjs .py .go .rs .java .kt .c .cc .cpp .h .hpp .cs .rb .php .sh .bash .zsh .sql .css .scss .vue .svelte .dockerfile".split(
    " ",
  ),
);
const INLINE_NAMES = new Set(["dockerfile", "makefile", "readme"]);
const MIME_BY_EXT = pairs(
  ".md=text/markdown .markdown=text/markdown .html=text/html .htm=text/html .json=application/json .yaml=application/yaml .yml=application/yaml .csv=text/csv .xml=application/xml",
);
const ENTITIES = pairs("&nbsp;= |&amp;=&|&lt;=<|&gt;=>|&quot;=\"|&#39;='", "|");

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
  if (!docreaderUrl) return parseInlineFallback(input);
  const { filename, content, mimeType, requestId } = input;
  const ctx = getRequestContext();
  const ms = options?.timeoutMs ?? Number(process.env.DOCREADER_TIMEOUT_MS);
  const tok =
    options?.authToken?.trim() || process.env.DOCREADER_AUTH_TOKEN?.trim();
  const tp = ctx ? formatTraceparent(ctx.traceId, ctx.spanId) : undefined;
  const headers = P.omitEmpty({
    "Content-Type": "application/json",
    "X-Docreader-Token": tok,
    "X-Request-Id": requestId ?? ctx?.requestId,
    traceparent: tp,
  }) as P.Hdrs;
  const b64 = Buffer.from(content).toString("base64");
  const body = JSON.stringify(
    P.omitEmpty({ filename, content_base64: b64, mime_type: mimeType }),
  );
  try {
    const t = Number.isFinite(ms) && ms > 0 ? ms : 120_000;
    const u = `${docreaderUrl.replace(/\/+$/u, "")}/parse`;
    const res = await fetch(u, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(t),
    });
    if (res.ok) return DocreaderParseResponseSchema.parse(await res.json());
    const err = await res.text();
    if (res.status === 401 || res.status === 403)
      throw new AppError(
        502,
        "bad_gateway",
        `Docreader authentication failed (${res.status}): ${err}`,
      );
    if (res.status >= 400 && res.status < 500)
      throw badRequest(
        `Docreader rejected ${filename} (${res.status}): ${err}`,
      );
  } catch (e) {
    if (e instanceof AppError) throw e;
  }
  return parseInlineFallback(input);
}

export function parseInlineFallback(
  input: ParseDocumentInput,
): DocreaderParseResponse {
  const ext = path.extname(input.filename).toLowerCase();
  const base = path.basename(input.filename).toLowerCase();
  const mime =
    input.mimeType?.toLowerCase() ?? MIME_BY_EXT[ext] ?? "text/plain";
  const isText = /(?:^text\/|json|yaml|xml|csv|javascript|typescript)/u.test(
    mime,
  );
  if (!INLINE_EXTS.has(ext) && !INLINE_NAMES.has(base) && ext && !isText)
    throw badRequest(
      `Document format "${ext || mime}" requires the Docreader service (DOCREADER_URL), which is currently unavailable.`,
    );
  const raw = new TextDecoder("utf-8", { fatal: false }).decode(input.content);
  let md = raw.replace(/\r\n/gu, "\n").trim();
  if (ext === ".html" || ext === ".htm" || mime.includes("text/html"))
    md = htmlToMarkdown(raw);
  else if (ext === ".csv" || ext === ".tsv") {
    const d = ext === ".tsv" ? "\t" : ",";
    const rows = md
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 200);
    md = P.formatMarkdownTable(
      rows.map((l) => l.split(d).map((c) => c.trim().replaceAll("|", "\\|"))),
    );
  } else if (ext === ".json")
    md = P.tryOr(
      () => `\`\`\`json\n${JSON.stringify(JSON.parse(raw), null, 2)}\n\`\`\``,
      raw.trim(),
    );
  const metadata = {
    page_count: 1,
    char_count: md.length,
    parser: "inline-fallback",
  };
  return {
    filename: input.filename,
    mime_type: mime,
    markdown: md,
    pages: [{ page_number: 1, text: md }],
    metadata,
  };
}

export function htmlToMarkdown(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/giu, "")
    .replace(
      /<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/giu,
      (_, l: string, b: string) => `\n${"#".repeat(Number(l))} ${b}\n`,
    )
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/giu, "\n- $1")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/giu, "\n$1\n")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/giu, "`$1`")
    .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu, "[$2]($1)")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gu, (m) => ENTITIES[m] ?? m)
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
