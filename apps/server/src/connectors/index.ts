import { dlopen, FFIType, read } from "bun:ffi";
import { access, mkdir, open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { DataSourceType, DocreaderPage } from "@okf-kb/shared";
import { runGit } from "../lib/subprocess.js";
import {
  AppError,
  badRequest,
  conflict,
  errorMessage,
} from "../services/errors.js";
import { parseDocumentWithDocreader } from "./docreader.js";
import { createFeishuClient } from "./external/feishu.js";
import * as P from "./external/plugin.js";

const toSet = (s: string) => new Set(s.split(" "));
const SKIP_DIRS = toSet(
  ".git node_modules dist build .next .nuxt target __pycache__ .venv venv coverage .turbo",
);
const SKIP_FILES = toSet(
  "pnpm-lock.yaml package-lock.json yarn.lock bun.lock bun.lockb cargo.lock",
);
const PRIO_CFGS = toSet(
  "package.json tsconfig.json pyproject.toml cargo.toml go.mod pom.xml build.gradle build.gradle.kts dockerfile docker-compose.yml docker-compose.yaml makefile .env.example biome.json turbo.json",
);
const PRIO_STEMS = toSet("index main app server cli lib mod routes __init__");
const NOTION_PFX = Object.fromEntries(
  "heading_1=# |heading_2=## |heading_3=### |bulleted_list_item=- |numbered_list_item=1. |quote=> |callout=> "
    .split("|")
    .map((p) => p.split("=") as [string, string]),
);
const NOTION_ID =
  /([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/iu;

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
  config: P.Obj;
  dataDir: string;
  docreaderUrl?: string;
  docreaderAuthToken?: string;
  docreaderTimeoutMs?: number;
  requestId?: string;
}
export interface ConnectorFetchResult {
  markdown: string;
  pages: DocreaderPage[];
  contentHash: string;
  uri?: string;
  mimeType: string;
  metadata: P.Obj;
}

function fail(msg: string): never {
  throw badRequest(msg);
}
const cfg = (c: P.Obj, ...ks: string[]) =>
  ks.map((k) => P.str(c[k]).trim()).find(Boolean);
const wrap = (
  markdown: string,
  uri: string | undefined,
  m: P.Obj,
  parser: string,
): ConnectorFetchResult => ({
  markdown,
  pages: [{ page_number: 1, text: markdown }],
  contentHash: P.hashContent(markdown),
  uri,
  mimeType: "text/markdown",
  metadata: { ...m, char_count: markdown.length, page_count: 1, parser },
});
async function parseToRes(
  i: ConnectorFetchInput,
  filename: string,
  content: Uint8Array,
  uri: string,
  extra: (fn: string) => P.Obj,
  mimeType?: string,
) {
  const { docreaderAuthToken: authToken, docreaderTimeoutMs: timeoutMs } = i;
  const p = await parseDocumentWithDocreader(
    { filename, content, mimeType, requestId: i.requestId },
    i.docreaderUrl,
    { authToken, timeoutMs },
  );
  return {
    markdown: p.markdown,
    pages: p.pages,
    contentHash: P.hashContent(p.markdown),
    uri,
    mimeType: p.mime_type,
    metadata: { ...p.metadata, ...extra(p.filename) },
  };
}
export const fetchSourceContent = (
  i: ConnectorFetchInput,
): Promise<ConnectorFetchResult> =>
  ({
    upload: fetchUpload,
    url: fetchUrl,
    git: fetchGit,
    feishu: fetchFeishu,
    notion: fetchNotion,
  })[i.type](i);

async function fetchUpload(i: ConnectorFetchInput) {
  const b =
    i.rawBytes ??
    (i.contentBase64
      ? new Uint8Array(Buffer.from(i.contentBase64, "base64"))
      : i.content !== undefined
        ? new TextEncoder().encode(i.content)
        : null);
  if (!b)
    fail("Upload source requires a multipart file, content, or contentBase64.");
  const fn =
    i.filename ??
    cfg(i.config, "filename") ??
    (i.name.includes(".") ? i.name : `${i.name}.md`);
  const uri = i.uri ?? `doc://${i.sourceId}`;
  return parseToRes(i, fn, b, uri, (filename) => ({ filename }), i.mimeType);
}

async function fetchUrl(i: ConnectorFetchInput) {
  const raw =
    i.uri ??
    cfg(i.config, "url", "uri") ??
    fail("URL source requires a valid http(s) uri or url.");
  const url = await P.assertSafeOutboundUrl(raw).catch((e) =>
    fail(errorMessage(e)),
  );
  const u = url.toString();
  const h = {
    "User-Agent": "OKF-KB-Platform/0.1.0",
    Accept: "text/markdown, text/html, text/plain, application/json;q=0.9",
  };
  const res = await P.safeFetch(u, { headers: h }, 20_000).catch((e) =>
    fail(`Failed to fetch ${u}: ${errorMessage(e)}`),
  );
  if (!res.ok) fail(`Failed to fetch ${u} (HTTP ${res.status}).`);
  const mime =
    res.headers.get("content-type")?.split(";")[0]?.trim() || "text/html";
  const ext = mime.includes("markdown") ? ".md" : ".html";
  const base = path.posix.basename(url.pathname) || `page${ext}`;
  const fn = base.includes(".") ? base : `${base}${ext}`;
  const buf = new Uint8Array(await res.arrayBuffer());
  return parseToRes(
    i,
    fn,
    buf,
    u,
    () => ({ url: u, webResource: `web://${u}` }),
    mime,
  );
}

const LOCK_EX = 2;
const LOCK_NB = 4;
const EINTR = 4;

interface FlockBinding {
  flock: (fd: number, op: number) => number;
  errno: () => number;
  eagain: number;
}

let flockBinding: FlockBinding | undefined;

function getFlockBinding(): FlockBinding {
  if (flockBinding) return flockBinding;
  if (process.platform === "darwin") {
    const lib = dlopen("libSystem.B.dylib", {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      __error: { args: [], returns: FFIType.ptr },
    });
    const errno = () => {
      const p = lib.symbols.__error();
      return p !== null ? read.i32(p) : -1;
    };
    errno();
    flockBinding = {
      flock: (fd, op) => lib.symbols.flock(fd, op),
      errno,
      eagain: 35,
    };
    return flockBinding;
  }
  if (process.platform === "linux") {
    const libs = [
      "libc.so.6",
      "libc.musl-aarch64.so.1",
      "libc.musl-x86_64.so.1",
    ];
    let lastErr: unknown;
    for (const name of libs) {
      try {
        const lib = dlopen(name, {
          flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
          __errno_location: { args: [], returns: FFIType.ptr },
        });
        const errno = () => {
          const p = lib.symbols.__errno_location();
          return p !== null ? read.i32(p) : -1;
        };
        errno();
        flockBinding = {
          flock: (fd, op) => lib.symbols.flock(fd, op),
          errno,
          eagain: 11,
        };
        return flockBinding;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(
      `Failed to load libc flock binding: ${errorMessage(lastErr)}`,
    );
  }
  throw new Error(
    `Unsupported platform for git checkout flock: ${process.platform}`,
  );
}

function scoreGitPriority(rel: string) {
  const low = rel.toLowerCase();
  const segs = low.split("/");
  const d = segs.length - 1;
  const f = segs[d] ?? "";
  if (d === 0 && /^readme(?:\.(?:md|mdx|txt))?$/u.test(f)) return 0;
  if (f.endsWith(".md") || f.endsWith(".mdx") || low.startsWith("docs/"))
    return d <= 1 ? 1 : 2;
  if (PRIO_CFGS.has(f)) return d <= 1 ? 3 : 4;
  if (PRIO_STEMS.has(f.replace(/\.[^.]+$/u, ""))) return d <= 2 ? 5 : 6;
  return 10 + Math.min(d, 10);
}

async function resolveGitRoot(
  i: ConnectorFetchInput,
  target: string,
  branch?: string,
) {
  const remote =
    /^(?:https?|ssh|git):\/\//iu.test(target) ||
    /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:.+/u.test(target);
  const isLocal = !remote || /^(?:file:|\/|\.\.?\/|~)/u.test(target);
  let repoRoot: string;
  if (isLocal) {
    if (!/^(?:true|1)$/iu.test(process.env.ALLOW_LOCAL_GIT_PATHS?.trim() ?? ""))
      fail(
        "Local Git repository paths are disabled. Set ALLOW_LOCAL_GIT_PATHS=true to enable local path ingestion.",
      );
    const raw = target.startsWith("file://")
      ? (P.tryOr(() => decodeURIComponent(new URL(target).pathname), null) ??
        fail(`Invalid file:// Git repository URL: ${target}`))
      : target.startsWith("file:")
        ? target.slice(5)
        : target;
    repoRoot = await realpath(path.resolve(raw)).catch((e) =>
      fail(
        `Git repository path is not accessible: ${target} (${errorMessage(e)})`,
      ),
    );
    const allowed = (process.env.ALLOWED_LOCAL_GIT_ROOTS ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    if (allowed.length) {
      const roots = await Promise.all(
        allowed.map((r) => realpath(path.resolve(r)).catch(() => null)),
      );
      const ok = (r: string | null) =>
        !!r && (repoRoot === r || repoRoot.startsWith(`${r}${path.sep}`));
      if (!roots.some(ok))
        fail("Local Git repository path is outside ALLOWED_LOCAL_GIT_ROOTS.");
    }
  } else {
    if (/^https?:\/\//iu.test(target))
      await P.assertSafeOutboundUrl(target).catch((e) => fail(errorMessage(e)));
    repoRoot = path.join(i.dataDir, "repos", i.kbId, i.sourceId);
    const bucket =
      (new Bun.CryptoHasher("sha256").update(i.sourceId).digest()[0] ?? 0) & 63;
    const lockDir = path.join(i.dataDir, "repos", i.kbId, ".locks");
    const lockPath = path.join(lockDir, `${bucket}.lock`);
    const { flock, errno, eagain } = getFlockBinding();
    await mkdir(lockDir, { recursive: true });
    await mkdir(path.dirname(repoRoot), { recursive: true });
    const lockHandle = await open(lockPath, "a+");
    try {
      let rc = -1;
      let err = 0;
      do {
        rc = flock(lockHandle.fd, LOCK_EX | LOCK_NB);
        err = rc === -1 ? errno() : 0;
      } while (rc === -1 && err === EINTR);
      if (rc === -1) {
        if (err === eagain) {
          throw conflict(
            `Git sync checkout lock for ${repoRoot} is currently busy; retry once the active sync completes.`,
            { reason: "source_sync_busy" },
          );
        }
        fail(`Failed to lock git checkout ${repoRoot} (errno ${err})`);
      }
      const git = (args: string[], cwd?: string, timeoutMs = 60_000) =>
        runGit(args, {
          cwd,
          timeoutMs,
          maxBuffer: 1024 * 1024,
          inheritFd: lockHandle.fd,
        });
      const hasGit = await access(path.join(repoRoot, ".git")).then(
        () => true,
        () => false,
      );
      try {
        if (hasGit) {
          await git(["fetch", "--depth", "1", "origin"], repoRoot);
          await git(["reset", "--hard", "FETCH_HEAD"], repoRoot, 30_000);
        } else {
          const args = "-c protocol.file.allow=never clone --depth 1".split(
            " ",
          );
          if (branch) args.push("--branch", branch);
          await git([...args, "--", target, repoRoot]);
        }
      } catch (e) {
        fail(
          `Failed to clone/sync git repository ${target}: ${errorMessage(e)}`,
        );
      }
    } finally {
      await lockHandle.close().catch(() => undefined);
    }
  }
  try {
    if (!(await stat(repoRoot)).isDirectory())
      fail(`Git repository path is not a directory: ${repoRoot}`);
  } catch (e) {
    if (e instanceof AppError) throw e;
    fail(
      `Git repository path is not accessible: ${target} (${errorMessage(e)})`,
    );
  }
  return { repoRoot, isLocal };
}

async function fetchGit(i: ConnectorFetchInput) {
  const target =
    i.uri ??
    cfg(i.config, "repoUrl", "repoPath", "url") ??
    fail(
      "Git source requires a repository URL or local repository path in uri / config.repoUrl.",
    );
  if (target.startsWith("-")) fail(`Invalid Git repository target: ${target}`);
  const branch = cfg(i.config, "branch");
  const { repoRoot, isLocal } = await resolveGitRoot(i, target, branch);
  const lim = Math.floor(Number(process.env.MAX_GIT_FILES));
  const maxGitFiles =
    Number.isFinite(lim) && lim > 0
      ? Math.min(10_000, Math.max(50, lim))
      : 2000;
  const manifest: Array<{ path: string; uri: string; bytes: number }> = [];
  const isBin = async (f: string) =>
    new Uint8Array(await Bun.file(f).slice(0, 1024).arrayBuffer()).includes(0);
  const walk = async (dir: string, pfx: string) => {
    if (manifest.length >= maxGitFiles) return;
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const e of entries) {
      if (manifest.length >= maxGitFiles) break;
      if (e.isSymbolicLink()) continue;
      const rel = pfx ? `${pfx}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && e.name[0] !== ".") await walk(abs, rel);
      } else if (e.isFile() && !SKIP_FILES.has(e.name.toLowerCase())) {
        const { size } = await stat(abs);
        if (size > 0 && size <= 512 * 1024 && !(await isBin(abs)))
          manifest.push({ path: rel, uri: `repo://${rel}`, bytes: size });
      }
    }
  };
  await walk(repoRoot, "");
  let inlined = manifest;
  let indexedOnly: typeof manifest = [];
  const totalB = manifest.reduce((s, e) => s + e.bytes, 0);
  if (manifest.length > 40 || totalB > 256 * 1024) {
    let bytes = 0;
    const picked = new Set<string>();
    const cmp = (a: { path: string }, b: { path: string }) =>
      scoreGitPriority(a.path) - scoreGitPriority(b.path) ||
      a.path.localeCompare(b.path);
    inlined = [...manifest].sort(cmp).filter((e) => {
      if (picked.size >= 40 || bytes + e.bytes > 256 * 1024) return false;
      picked.add(e.path);
      bytes += e.bytes;
      return true;
    });
    indexedOnly = manifest.filter((e) => !picked.has(e.path));
  }
  const readSec = async (e: (typeof manifest)[number]) => {
    const txt = (await Bun.file(path.join(repoRoot, e.path)).text()).trim();
    const ext = path.extname(e.path).slice(1);
    const body =
      ext === "md" || ext === "markdown"
        ? txt
        : `\`\`\`${ext || "text"}\n${txt}\n\`\`\``;
    return `## ${e.path}\n\nSource: \`${e.uri}\`\n\n${body}`;
  };
  const sections = await Promise.all(inlined.map(readSec));
  if (indexedOnly.length) {
    const idx = indexedOnly
      .map((e) => `- \`${e.uri}\` (${e.bytes} bytes)`)
      .join("\n");
    sections.push(
      `## Repository File Index\n\nAdditional repository files indexed without inline content. Use \`list_repo_files\` and \`read_repo_file\` to inspect them on demand.\n\n${idx}`,
    );
  }
  const body = sections.length
    ? sections.join("\n\n")
    : "No readable text or code files were discovered.";
  const meta = {
    repoRoot,
    isLocal,
    ...(branch ? { branch } : {}),
    maxGitFiles,
    fileCount: manifest.length,
    inlinedFileCount: inlined.length,
    indexedOnlyFileCount: indexedOnly.length,
    fileManifest: manifest,
    files: manifest.map((x) => x.path),
    repoUris: manifest.map((x) => x.uri),
  };
  return wrap(
    `# Repository: ${i.name}\n\n${body}`,
    target,
    meta,
    "git-connector",
  );
}

async function fetchFeishu(i: ConnectorFetchInput) {
  const { config: c, uri } = i;
  const env = process.env;
  const creds = {
    accessToken: cfg(c, "accessToken", "token") ?? env.FEISHU_ACCESS_TOKEN,
    appId: cfg(c, "appId") ?? env.FEISHU_APP_ID,
    appSecret: cfg(c, "appSecret") ?? env.FEISHU_APP_SECRET,
  };
  const docId =
    cfg(c, "documentId", "docId") ??
    /\/(?:docx|docs|wiki)\/([A-Za-z0-9_-]+)/u.exec(uri ?? "")?.[1] ??
    fail(
      "Feishu connector requires config.documentId (or a Feishu docx/wiki URL in uri).",
    );
  if (!creds.accessToken && (!creds.appId || !creds.appSecret))
    fail(
      "Feishu connector credentials missing: provide config.accessToken (or config.appId + config.appSecret / FEISHU_APP_ID + FEISHU_APP_SECRET).",
    );
  const ep = `/open-apis/docx/v1/documents/${encodeURIComponent(docId)}/raw_content`;
  const data = await createFeishuClient("https://open.feishu.cn", creds)
    .then((g) => g<P.Dict>(ep))
    .catch((e) => fail(errorMessage(e)));
  if (typeof data.content !== "string")
    fail(`Feishu API returned an error for ${docId}: empty content`);
  return wrap(
    `# ${i.name}\n\n${data.content.trim()}`,
    uri ?? `feishu://docx/${docId}`,
    { provider: "feishu", documentId: docId },
    "feishu-connector",
  );
}

function renderNotionBlock(b: P.Obj, depth = 0) {
  const type = P.str(b.type);
  const body = b[type];
  if (!P.isRecord(body)) return "";
  const plain = (x: unknown) => (P.isRecord(x) ? P.str(x.plain_text) : "");
  const text = Array.isArray(body.rich_text)
    ? body.rich_text.map(plain).join("").trim()
    : "";
  if (!text) return "";
  const ind = "  ".repeat(depth);
  if (type === "to_do")
    return `${ind}- [${body.checked === true ? "x" : " "}] ${text}`;
  if (type === "code")
    return `\`\`\`${P.str(body.language)}\n${text}\n\`\`\``
      .split("\n")
      .map((l) => ind + l)
      .join("\n");
  return `${ind}${NOTION_PFX[type] ?? ""}${text}`;
}

async function fetchNotion(i: ConnectorFetchInput) {
  const token =
    cfg(i.config, "token", "apiKey") ??
    process.env.NOTION_API_KEY ??
    fail(
      "Notion connector credentials missing: provide config.token / config.apiKey or set NOTION_API_KEY.",
    );
  const pageId =
    cfg(i.config, "pageId") ??
    NOTION_ID.exec(i.uri ?? "")?.[1] ??
    fail(
      "Notion connector requires config.pageId (or a Notion page URL in uri).",
    );
  const headers = {
    Authorization: `Bearer ${token}`,
    "Notion-Version": "2022-06-28",
  };
  type NotionPage = {
    results?: P.Obj[];
    has_more?: boolean;
    next_cursor?: string | null;
  };
  let fetched = 0;
  let rendered = 0;
  const load = async (id: string, depth: number): Promise<string[]> => {
    const raw: P.Obj[] = [];
    for (let pg = 0, cur = ""; pg < 10 && fetched < 1000; pg += 1) {
      const q = P.qs({ page_size: "100", start_cursor: cur });
      const u = `https://api.notion.com/v1/blocks/${encodeURIComponent(id)}/children?${q}`;
      const res = await fetch(u, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        if (depth === 0)
          fail(`Failed to fetch Notion page ${id} (HTTP ${res.status}).`);
        break;
      }
      const d = (await res.json()) as NotionPage;
      const take = (d.results ?? []).slice(0, 1000 - fetched);
      raw.push(...take);
      fetched += take.length;
      if (!d.has_more || !d.next_cursor || fetched >= 1000) break;
      cur = d.next_cursor;
    }
    const out: string[] = [];
    for (const b of raw) {
      const own = renderNotionBlock(b, depth);
      if (own) rendered += 1;
      const cid = P.str(b.id);
      const kids =
        b.has_children === true && cid && depth < 3 && fetched < 1000
          ? await load(cid, depth + 1)
          : [];
      const joined = [own, kids.join("\n")].filter(Boolean).join("\n");
      if (joined) out.push(joined);
    }
    return out;
  };
  const md = `# ${i.name}\n\n${(await load(pageId, 0)).join("\n\n")}`.trim();
  return wrap(
    md,
    i.uri ?? `notion://page/${pageId}`,
    { provider: "notion", pageId, blockCount: rendered },
    "notion-connector",
  );
}
