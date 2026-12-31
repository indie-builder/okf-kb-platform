import type * as S from "@okf-kb/shared";
import { FeishuSyncConfigSchema } from "@okf-kb/shared";
import { AppError, badGateway, badRequest } from "../../services/errors.js";
import * as P from "./plugin.js";

type Style = Partial<
  Record<"bold" | "italic" | "strikethrough" | "inline_code", boolean>
> & { link?: { url?: string } };
type TextEl = {
  text_run?: { content?: string; text_element_style?: Style };
  mention_doc?: P.Dict;
  mention_user?: P.Dict;
  equation?: P.Dict;
};
type BodyKey =
  | `heading${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "page"
  | "text"
  | "bullet"
  | "ordered"
  | "code"
  | "quote"
  | "todo";
type FeishuDocxBlock = Partial<
  Record<
    BodyKey,
    { elements?: TextEl[]; style?: { language?: number; done?: boolean } }
  >
> & {
  block_id?: string;
  parent_id?: string;
  children?: string[];
  block_type?: number;
  callout?: { emoji_id?: string };
  table?: {
    cells?: string[];
    property?: { row_size?: number; column_size?: number };
  };
};
type WikiNode = P.Dict & { has_child?: boolean };
type FeishuGet = <T>(ep: string) => Promise<T>;
type ApiRes<T = unknown> = {
  code?: number;
  msg?: string;
  data?: T;
  tenant_access_token?: string;
};

const enc = encodeURIComponent;
const CODE_LANGS: Record<number, string> = Object.fromEntries(
  "1:plaintext 7:bash 10:c 12:cpp 15:css 22:go 24:html 29:java 30:javascript 31:json 39:markdown 49:python 53:rust 56:sql 63:typescript 67:yaml"
    .split(" ")
    .map((p) => [Number(p.split(":")[0]), p.split(":")[1]!]),
);
const SIMPLE: Record<number, [BodyKey, string]> = {
  1: ["page", "# "],
  2: ["text", ""],
  12: ["bullet", "- "],
  15: ["quote", "> "],
};
const isDoc = (t?: string) =>
  ["docx", "doc"].includes((t ?? "docx").toLowerCase());
const normalizeTokenList = (list?: readonly string[]) => {
  if (!list) return undefined;
  const out = [...new Set(list.map((x) => x.trim()).filter(Boolean))];
  return out.length ? out : undefined;
};
const wikiUrl = (sid: string, q: string) =>
  `/open-apis/wiki/v2/spaces/${enc(sid)}/nodes?${q}`;
const driveUrl = (q: string) => `/open-apis/drive/v1/files?${q}`;
const docxUrl = (id: string, tail = "") =>
  `/open-apis/docx/v1/documents/${enc(id)}${tail}`;
function fail(m: string): never {
  throw new Error(m);
}
const BEARER_TOKEN_RE =
  /\bBearer\s+(?!\[REDACTED\](?:$|[\s"'`,;)\]}]))[^\s"'`,;)\]}]+/giu;
function redactFeishuText(raw: string, secrets: readonly string[]): string {
  let out = P.redactUrlSecrets(raw);
  for (const sec of secrets) {
    if (out.includes(sec)) out = out.replaceAll(sec, "[REDACTED]");
  }
  return out.replace(BEARER_TOKEN_RE, "Bearer [REDACTED]");
}
function redactFeishuValue(
  value: unknown,
  secrets: readonly string[],
): unknown {
  if (typeof value === "string") return redactFeishuText(value, secrets);
  if (Array.isArray(value))
    return value.map((v) => redactFeishuValue(v, secrets));
  if (P.isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactFeishuValue(v, secrets)]),
    );
  return value;
}
function sanitizeFeishuError(
  err: unknown,
  secrets: readonly string[],
  seen = new Set<unknown>(),
): Error {
  seen.add(err);
  if (err instanceof AppError) {
    const msg = redactFeishuText(err.message, secrets);
    const details =
      err.details !== undefined
        ? redactFeishuValue(err.details, secrets)
        : undefined;
    const cause =
      err.cause !== undefined && !seen.has(err.cause)
        ? sanitizeFeishuError(err.cause, secrets, seen)
        : undefined;
    return new AppError(err.status, err.code, msg, {
      details,
      isOperational: err.isOperational,
      ...(cause !== undefined ? { cause } : {}),
    });
  }
  if (err instanceof Error) {
    const msg = redactFeishuText(err.message, secrets);
    const cause =
      err.cause !== undefined && !seen.has(err.cause)
        ? sanitizeFeishuError(err.cause, secrets, seen)
        : undefined;
    const clean = new Error(msg, cause !== undefined ? { cause } : undefined);
    clean.name = err.name;
    return clean;
  }
  return new Error(redactFeishuText(String(err), secrets));
}
type FeishuRedactor = {
  add: (value?: string) => void;
  text: (raw: string) => string;
  value: <T>(v: T) => T;
  error: (err: unknown) => Error;
};
function createFeishuRedactor(
  c: Pick<S.FeishuSyncConfig, "accessToken" | "appSecret">,
): FeishuRedactor {
  const raw = new Set<string>();
  const add = (value?: string) => {
    const trimmed = value?.trim();
    if (!trimmed || trimmed.length < 4) return;
    raw.add(trimmed);
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) raw.add(encoded);
  };
  add(c.accessToken);
  add(c.appSecret);
  const list = () => [...raw].sort((a, b) => b.length - a.length);
  return {
    add,
    text: (s) => redactFeishuText(s, list()),
    value: <T>(v: T) => redactFeishuValue(v, list()) as T,
    error: (e) => sanitizeFeishuError(e, list()),
  };
}

function renderEls(els?: readonly TextEl[]) {
  return (els ?? [])
    .map(({ text_run: r, mention_doc: m, mention_user: u, equation: q }) => {
      if (r) {
        let t = r.content ?? "";
        const s = r.text_element_style;
        if (t.trim() && s) {
          if (s.inline_code) t = `\`${t}\``;
          if (s.bold) t = `**${t}**`;
          if (s.italic) t = `*${t}*`;
          if (s.strikethrough) t = `~~${t}~~`;
        }
        if (s?.link?.url) {
          const lu = P.safeDecodeUri(s.link.url);
          t = `[${t || lu}](${lu})`;
        }
        return t;
      }
      if (m) {
        const l = m.title ?? m.token ?? "doc";
        return m.url ? `[${l}](${m.url})` : l;
      }
      if (u) return `@${u.user_id ?? "member"}`;
      return q?.content ? `$${q.content}$` : "";
    })
    .join("");
}

export function convertFeishuBlocksToMarkdown(
  blocks: readonly FeishuDocxBlock[],
  fallbackTitle?: string,
): string {
  const byId = new Map(
    blocks.filter((b) => b.block_id).map((b) => [b.block_id!, b]),
  );
  const consumed = new Set<string>();
  const mark = (id: string, seen = new Set<string>()) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of byId.get(id)?.children ?? []) {
      consumed.add(c);
      mark(c, seen);
    }
  };
  for (const b of blocks)
    if (b.block_id && [19, 31, 34].includes(b.block_type ?? 0))
      mark(b.block_id);
  let ord = 0;
  let lastP = "";
  const inline = (id: string): string => {
    const n = byId.get(id);
    if (!n) return "";
    const parts = [render(n, true), ...(n.children ?? []).map(inline)];
    return parts.filter(Boolean).join(" ").replace(/\s+/gu, " ").trim();
  };
  const render = (b: FeishuDocxBlock, compact = false): string => {
    const t = b.block_type ?? 0;
    if (t !== 13) {
      ord = 0;
      lastP = "";
    }
    const txt = (k: BodyKey) => renderEls(b[k]?.elements).trim();
    if (t >= 3 && t <= 11) {
      const i = (t - 2) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
      const s = txt(`heading${i}`);
      return s ? (compact ? s : `${"#".repeat(Math.min(i, 6))} ${s}`) : "";
    }
    const sb = SIMPLE[t];
    if (sb) {
      const s = txt(sb[0]);
      return s ? `${sb[1]}${s}` : "";
    }
    if (t === 13) {
      const p = b.parent_id ?? "";
      ord = p === lastP ? ord + 1 : 1;
      lastP = p;
      const s = txt("ordered");
      return s ? `${ord}. ${s}` : "";
    }
    if (t === 14)
      return `\`\`\`${CODE_LANGS[b.code?.style?.language ?? 1] ?? ""}\n${renderEls(b.code?.elements)}\n\`\`\``;
    if (t === 17) {
      const s = txt("todo");
      return s ? `- [${b.todo?.style?.done ? "x" : " "}] ${s}` : "";
    }
    if (t === 19 || t === 34)
      return (b.children ?? [])
        .flatMap((id) => {
          const n = byId.get(id);
          const s = n ? render(n) : "";
          return s ? s.split("\n").map((l) => `> ${l}`) : [];
        })
        .join("\n");
    if (t === 22) return "---";
    if (t === 31) {
      const { row_size: rows = 0, column_size: cols = 0 } =
        b.table?.property ?? {};
      const cs = b.table?.cells ?? [];
      if (rows <= 0 || cols <= 0 || !cs.length) return "";
      const cVal = (id?: string) =>
        id ? inline(id).replace(/\|/gu, "\\|") : "";
      return P.formatMarkdownTable(
        Array.from({ length: rows }, (_, r) =>
          Array.from({ length: cols }, (_, c) => cVal(cs[r * cols + c])),
        ),
      );
    }
    return "";
  };
  const out = blocks
    .filter((b) => !b.block_id || !consumed.has(b.block_id))
    .map((b) => render(b))
    .filter(Boolean);
  const md =
    out.join("\n\n").trim() || (fallbackTitle ? `# ${fallbackTitle}` : "");
  return md ? `${md}\n` : "";
}

async function createFeishuClientInternal(
  base: string,
  c: Pick<S.FeishuSyncConfig, "accessToken" | "appId" | "appSecret">,
  redactor: FeishuRedactor,
): Promise<FeishuGet> {
  const chk = (d: ApiRes, ctx: string, bad = false) => {
    if ((d.code ?? 0) !== 0 || bad)
      fail(
        redactor.text(
          `Feishu ${ctx} failed (code=${String(d.code ?? -1)}): ${d.msg ?? "unknown error"}`,
        ),
      );
  };
  let token = c.accessToken?.trim();
  if (!token) {
    const id = c.appId?.trim();
    const sec = c.appSecret?.trim();
    if (!id || !sec)
      fail(
        "Provide either accessToken or both appId and appSecret for Feishu/Lark authentication.",
      );
    const body = JSON.stringify({ app_id: id, app_secret: sec });
    const h = { "Content-Type": "application/json" };
    const u = `${base}/open-apis/auth/v3/tenant_access_token/internal`;
    let data: ApiRes;
    try {
      ({ data } = await P.fetchJson<ApiRes>(u, {
        method: "POST",
        headers: h,
        body,
      }));
    } catch (err) {
      throw redactor.error(err);
    }
    const exchanged = data.tenant_access_token?.trim();
    if (exchanged) redactor.add(exchanged);
    chk(data, "auth", !exchanged);
    token = exchanged!;
  }
  redactor.add(token);
  const h = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  return async <T>(ep: string) => {
    try {
      const { data } = await P.fetchJson<ApiRes<T>>(`${base}${ep}`, {
        headers: h,
      });
      chk(data, `API ${ep}`);
      if (data.data === undefined)
        fail(redactor.text(`Feishu API ${ep} returned empty data.`));
      return data.data;
    } catch (err) {
      throw redactor.error(err);
    }
  };
}

export async function createFeishuClient(
  base: string,
  c: Pick<S.FeishuSyncConfig, "accessToken" | "appId" | "appSecret">,
): Promise<FeishuGet> {
  return createFeishuClientInternal(base, c, createFeishuRedactor(c));
}

async function* paged<T>(
  get: FeishuGet,
  urlOf: (pt: string) => string,
  drive = false,
  max = 50,
) {
  const lk = drive ? "files" : "items";
  const nk = drive ? "next_page_token" : "page_token";
  for (let pt = "", hop = 0; hop < max; hop += 1) {
    const d = await get<P.Obj>(urlOf(pt));
    const rows = d[lk];
    if (!Array.isArray(rows))
      throw badGateway("飞书未返回完整清单，请检查数据范围和访问权限后重试。");
    for (const x of rows as T[]) yield x;
    const next = P.str(d[nk]);
    if (!d.has_more) return;
    if (!next || next === pt || hop + 1 === max)
      throw badGateway("飞书分页清单不完整，请缩小范围后重试。");
    pt = next;
  }
}

async function runFeishuSync(
  v: "feishu" | "lark",
  defBase: string,
  c: S.FeishuSyncConfig,
  cur: P.Obj | null,
  mode: S.SyncMode,
  write?: P.SyncBatchWriter,
): Promise<P.ExternalFetchResult> {
  const redactor = createFeishuRedactor(c);
  try {
    const spaceId = c.spaceId?.trim() || undefined;
    const folderToken = c.folderToken?.trim() || undefined;
    const ids = normalizeTokenList(c.documentIds) ?? [];
    if (!spaceId && !folderToken && !ids.length)
      throw badRequest(
        "Feishu/Lark sync requires at least one scope: spaceId, folderToken, or documentIds.",
      );
    const get = await createFeishuClientInternal(
      P.assertHttpBaseUrl(c.baseUrl, defBase),
      c,
      redactor,
    );
    type Cand = [string, string, string, string, P.Obj];
    const cands: Cand[] = [];
    const seen = new Set<string>();
    const selected = new Set(normalizeTokenList(c.wikiNodeTokens));
    const walkWiki = async (
      sid: string,
      parent?: string,
      includeAll = !selected.size,
    ) => {
      const u = (pt: string) =>
        wikiUrl(
          sid,
          P.qs({ page_size: "50", parent_node_token: parent, page_token: pt }),
        );
      for await (const n of paged<WikiNode>(get, u)) {
        const nt = n.node_token ?? "";
        if (!nt) throw badGateway("飞书清单缺少节点标识，已停止同步。");
        if (seen.has(`w:${nt}`)) continue;
        seen.add(`w:${nt}`);
        const ot = (n.obj_type ?? "docx").toLowerCase();
        const tok = n.obj_token;
        const included = includeAll || selected.has(nt);
        if (included && isDoc(ot)) {
          if (!tok) throw badGateway("飞书清单缺少文档标识，已停止同步。");
          const sp = n.space_id ?? sid;
          const et = n.obj_edit_time ?? n.node_edit_time ?? "";
          const ttl = n.title?.trim() || nt;
          const m = {
            provider: v,
            spaceId: sp,
            nodeToken: nt,
            objToken: tok,
            objType: ot,
          };
          cands.push([`${v}://${sp}/${nt}`, tok, ttl, et, m]);
        }
        if (n.has_child) await walkWiki(sid, nt, included);
      }
    };
    const walkDrive = async (root: string, folder: string) => {
      if (seen.has(`d:${folder}`)) return;
      seen.add(`d:${folder}`);
      const u = (pt: string) =>
        driveUrl(
          P.qs({ folder_token: folder, page_size: "50", page_token: pt }),
        );
      for await (const f of paged<P.Dict>(get, u, true)) {
        const tok = f.token;
        if (!tok) throw badGateway("飞书清单缺少文件标识，已停止同步。");
        if (f.type === "folder") {
          await walkDrive(root, tok);
          continue;
        }
        const ft = (f.type ?? "docx").toLowerCase();
        if (isDoc(ft)) {
          const ttl = f.name?.trim() || tok;
          const et = f.modified_time ?? "";
          const m = {
            provider: v,
            folderToken: root,
            fileToken: tok,
            fileType: ft,
            ...P.omitEmpty({ url: f.url }),
          };
          cands.push([`${v}://drive/${tok}`, tok, ttl, et, m]);
        }
      }
    };
    const fetchMd = async (id: string, fb: string) => {
      const all: FeishuDocxBlock[] = [];
      const u = (pt: string) =>
        docxUrl(id, `/blocks?${P.qs({ page_size: "500", page_token: pt })}`);
      try {
        for await (const b of paged<FeishuDocxBlock>(get, u, false, 30))
          all.push(b);
      } catch {
        all.length = 0;
      }
      const md = all.length ? convertFeishuBlocksToMarkdown(all, fb) : "";
      if (md.trim()) return md;
      const raw = (
        (await get<P.Dict>(docxUrl(id, "/raw_content"))).content ?? ""
      ).trim();
      return raw ? `${raw}\n` : `# ${fb}\n`;
    };
    if (spaceId) await walkWiki(spaceId);
    if (folderToken) await walkDrive(folderToken, folderToken);
    const loadId = async (docId: string): Promise<Cand> => {
      const res = await get<{ document?: P.Obj }>(docxUrl(docId)).catch(
        () => null,
      );
      const d = res?.document;
      const et = d?.revision_id !== undefined ? String(d.revision_id) : "";
      const ttl = P.str(d?.title) || docId;
      return [`${v}://doc/${docId}`, docId, ttl, et, { provider: v, docId }];
    };
    cands.push(
      ...(await P.mapWithConcurrency(ids, P.DEFAULT_FETCH_CONCURRENCY, loadId)),
    );
    type Prev = { editTime: string; contentHash?: string };
    const prevMap: Record<string, Prev> = {};
    if (P.isRecord(cur?.items))
      for (const [uri, e] of Object.entries(cur.items))
        if (P.isRecord(e) && typeof e.editTime === "string")
          prevMap[uri] = {
            editTime: e.editTime,
            ...P.omitEmpty({ contentHash: P.str(e.contentHash) }),
          };
    const inc = mode === "incremental";
    const load = async (
      [key, docId, title, et, metadata]: Cand,
      prev?: Prev,
    ) => {
      const content = await fetchMd(docId, title);
      const contentHash = P.hashContent(content);
      const val: Prev = { editTime: et, contentHash };
      if (inc && prev?.contentHash === contentHash) return { val };
      const s = title.replace(/[\\/]+/gu, "-");
      const filename = /\.md$/iu.test(s) ? s : `${s}.md`;
      const item = {
        externalUri: key,
        filename,
        title,
        content,
        contentHash,
        ...(et ? { sourceVersion: et } : {}),
        mimeType: "text/markdown",
        metadata,
      };
      return { val, item };
    };
    const skip = (cnd: Cand, p: Prev) =>
      inc && !!cnd[3] && p.editTime === cnd[3];
    return await P.diffSync(cands, prevMap, skip, load, {
      cur: (items) => ({ items }),
      present: true,
      write,
    });
  } catch (err) {
    throw redactor.error(err);
  }
}

const listSpaces = async (get: FeishuGet) =>
  (await get<{ items?: P.Dict[] }>("/open-apis/wiki/v2/spaces?page_size=50"))
    .items ?? [];

function createFeishuPlugin(
  v: "feishu" | "lark",
): P.ConnectorPlugin<S.FeishuSyncConfig> {
  const lark = v === "lark";
  const def = lark ? "https://open.larksuite.com" : "https://open.feishu.cn";
  const name = lark ? "Lark" : "Feishu (飞书)";
  const ok = (m: string, d: P.Obj) => ({ ok: true, message: m, details: d });
  const parseScope = (raw: P.Obj): S.FeishuSyncConfig => {
    const cleaned: P.Obj = { ...raw };
    for (const k of ["baseUrl", "spaceId", "folderToken"])
      if (typeof cleaned[k] === "string") {
        const t = cleaned[k].trim();
        if (t) cleaned[k] = t;
        else delete cleaned[k];
      }
    for (const k of ["wikiNodeTokens", "documentIds"])
      if (
        Array.isArray(cleaned[k]) &&
        cleaned[k].every((x): x is string => typeof x === "string")
      ) {
        const norm = normalizeTokenList(cleaned[k]);
        if (norm) cleaned[k] = norm;
        else delete cleaned[k];
      }
    const p = FeishuSyncConfigSchema.parse(cleaned);
    if (p.wikiNodeTokens?.length && !p.spaceId)
      fail("Wiki node selection requires a space ID.");
    return { ...p, baseUrl: P.assertHttpBaseUrl(p.baseUrl, def) };
  };
  const validate = (raw: P.Obj): S.FeishuSyncConfig => {
    const p = parseScope(raw);
    if (!p.accessToken?.trim() && !(p.appId?.trim() && p.appSecret?.trim()))
      fail(`${name} requires either accessToken or both appId and appSecret.`);
    return p;
  };
  const toIdentity = (c: S.FeishuSyncConfig): P.ConnectorSourceIdentity => {
    const baseUrl = P.normalizeCanonicalBaseUrl(c.baseUrl, def);
    const label = lark ? "Lark" : "Feishu";
    const spaceId = c.spaceId?.trim() || null;
    const wikiNodeTokens = [
      ...(normalizeTokenList(c.wikiNodeTokens) ?? []),
    ].sort();
    const folderToken = c.folderToken?.trim() || null;
    const documentIds = [...(normalizeTokenList(c.documentIds) ?? [])].sort();
    const target = spaceId || folderToken || documentIds[0] || "";
    return {
      key: P.buildCanonicalIdentityKey(v, target || "all", [
        v,
        baseUrl,
        spaceId,
        wikiNodeTokens,
        folderToken,
        documentIds,
      ]),
      defaultName: target ? `${label} ${target}` : label,
      defaultDescription: target
        ? `Auto-synced from ${label} ${target}`
        : `Auto-synced from ${label}`,
    };
  };
  return {
    manifest: {
      id: v,
      name,
      category: "docs",
      uriScheme: v,
      description: `Sync ${lark ? "Lark" : "Feishu"} Wiki spaces, Drive folders, and Docx documents into OKF v0.3 knowledge bases.`,
      capabilities: {
        incremental: true,
        browse: true,
        deletions: true,
        webhook: false,
      },
      configFields: P.parseFields(`
appId|App ID|text|auth|cli_a1b2c3d4...|Required unless a static accessToken is supplied.||
appSecret|App Secret|secret|auth|App Secret|||
accessToken|Tenant / User Access Token|secret|auth|t-...|Optional direct Bearer token instead of App ID/Secret.||
spaceId|Wiki Space ID|text|scope|7321...|||
wikiNodeTokens|Wiki Node Tokens|string-list|scope|wikcn...|||
folderToken|Drive Folder Token|text|scope|fldcn...|||
documentIds|Specific Document IDs|string-list|scope|doxcn1..., doxcn2...|||
baseUrl|Open API Base URL|url|advanced|${def}||${def}|`),
    },
    validateConfig: (raw) => {
      const p = validate(raw);
      if (!p.spaceId && !p.folderToken && !p.documentIds?.length)
        fail(
          `${name} requires at least one sync scope: spaceId, folderToken, or documentIds.`,
        );
      return p;
    },
    validateDiscoveryConfig: validate,
    maskConfig: (c) => {
      const { appId, spaceId, wikiNodeTokens, folderToken, documentIds } = c;
      const baseUrl = P.tryOr(
        () => P.assertHttpBaseUrl(c.baseUrl, def),
        P.redactUrlSecrets(P.str(c.baseUrl).trim() || def),
      );
      return {
        ...P.omitEmpty({
          baseUrl,
          appId,
          spaceId,
          wikiNodeTokens,
          folderToken,
          documentIds,
        }),
        hasToken: !!c.accessToken?.trim(),
        hasAppSecret: !!c.appSecret?.trim(),
      };
    },
    canonicalIdentity: toIdentity,
    canonicalIdentityFromRaw(raw) {
      const cleaned: P.Obj = { ...raw };
      delete cleaned.appId;
      delete cleaned.appSecret;
      delete cleaned.accessToken;
      const scope = P.tryOr(() => parseScope(cleaned), null);
      return scope ? toIdentity(scope) : null;
    },
    async testConnection(c) {
      const redactor = createFeishuRedactor(c);
      try {
        const get = await createFeishuClientInternal(
          P.assertHttpBaseUrl(c.baseUrl, def),
          c,
          redactor,
        );
        if (c.spaceId) {
          const d = await get<{ items?: WikiNode[] }>(
            wikiUrl(c.spaceId, "page_size=5"),
          );
          return redactor.value(
            ok(`Connected to ${name} Wiki space ${c.spaceId}`, {
              sampleNodeCount: (d.items ?? []).length,
            }),
          );
        }
        if (c.folderToken) {
          const d = await get<{ files?: P.Dict[] }>(
            driveUrl(P.qs({ folder_token: c.folderToken, page_size: "5" })),
          );
          return redactor.value(
            ok(`Connected to ${name} Drive folder ${c.folderToken}`, {
              sampleFileCount: (d.files ?? []).length,
            }),
          );
        }
        const items = await listSpaces(get);
        const spaces = items.flatMap((s) =>
          s.space_id ? [{ id: s.space_id, name: s.name ?? s.space_id }] : [],
        );
        return redactor.value(
          ok(`Authenticated with ${name} Open API`, {
            visibleSpaces: items.length,
            spaces,
          }),
        );
      } catch (err) {
        throw redactor.error(err);
      }
    },
    async listResources(c, pid) {
      const redactor = createFeishuRedactor(c);
      try {
        const get = await createFeishuClientInternal(
          P.assertHttpBaseUrl(c.baseUrl, def),
          c,
          redactor,
        );
        if (c.folderToken && !c.spaceId) {
          const q = P.qs({
            folder_token: pid ?? c.folderToken,
            page_size: "50",
          });
          const { files } = await get<{ files?: P.Dict[] }>(driveUrl(q));
          return P.mapRes(files, (f) => {
            const id = f.token;
            const k =
              f.type === "folder" ? "folder" : isDoc(f.type) ? "doc" : "file";
            return id
              ? [id, f.name ?? id, f.name ?? id, k, f.url, f.modified_time]
              : null;
          });
        }
        if (c.spaceId) {
          const q = P.qs({ page_size: "50", parent_node_token: pid });
          const { items } = await get<{ items?: WikiNode[] }>(
            wikiUrl(c.spaceId, q),
          );
          return P.mapRes(items, (n) => {
            const id = n.node_token;
            const p = `${c.spaceId}/${id}`;
            const k = n.has_child ? "folder" : "doc";
            return id
              ? [id, n.title ?? id, p, k, undefined, n.obj_edit_time]
              : null;
          });
        }
        return P.mapRes(await listSpaces(get), (s) =>
          s.space_id
            ? [s.space_id, s.name ?? s.space_id, s.space_id, "space"]
            : null,
        );
      } catch (err) {
        throw redactor.error(err);
      }
    },
    fetchChanges: (c, cur, mode, write) =>
      runFeishuSync(v, def, c, cur, mode, write),
  };
}

export const feishuConnectorPlugin = createFeishuPlugin("feishu");
export const larkConnectorPlugin = createFeishuPlugin("lark");
