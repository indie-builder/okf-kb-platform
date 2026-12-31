import { expect } from "e2e";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createServerRuntime,
  type ServerRuntime,
} from "../../../apps/server/src/app.js";
import { createTestDatabase } from "../../../scripts/test-postgres.js";
import { loadConfig } from "../../../apps/server/src/config.js";

export const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
export const SERVER_DIR = path.join(REPO_ROOT, "apps/server");
export const CLI_BIN = path.join(REPO_ROOT, "apps/cli/dist/index.js");
export type Rec = Record<string, unknown>;
type StrMap = Record<string, string>;
type Subproc = Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">;
export interface ReqOpts {
  method?: string;
  token?: string;
  cookie?: string;
  origin?: string;
  headers?: StrMap;
  body?: unknown;
}

const BOOT_ENV = Object.fromEntries(
  "NODE_ENV=production AUTH_REQUIRED=true DB_POOL_MAX=4 SERVER_ROLE=api TRUST_PROXY=true LOG_LEVEL=error RATE_LIMIT_RPM=10000 ANTHROPIC_API_KEY= DOCREADER_URL= REDIS_URL="
    .split(" ")
    .map((kv) => kv.split("=")),
);

export const asRecord = (v: unknown): Rec => {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error(`Expected JSON object, got ${typeof v}`);
  return v as Rec;
};
export const asArray = (v: unknown): unknown[] => {
  if (!Array.isArray(v))
    throw new Error(`Expected JSON array, got ${typeof v}`);
  return v;
};
export const recs = (v: unknown) => asArray(v).map(asRecord);
export const evtData = (evts: Rec[], type: string) =>
  asRecord(evts.find((e) => e.type === type)?.data);

export function extractSessionCookie(headers: Headers): string {
  for (const h of [
    ...headers.getSetCookie(),
    headers.get("set-cookie") ?? "",
  ]) {
    const m = /(okf_session=[^;]+)/u.exec(h);
    if (m?.[1]) return m[1];
  }
  throw new Error("Expected okf_session Set-Cookie header");
}

export const parseUiStreamEvents = (sse: string): Rec[] =>
  sse
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((p) => p.startsWith("{"))
    .map((p) => JSON.parse(p) as Rec);

export async function httpRequest(
  baseUrl: string,
  pathname: string,
  opts: ReqOpts = {},
) {
  const headers: StrMap = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.origin !== undefined) headers.Origin = opts.origin;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method ?? "GET",
    headers,
    body,
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: text.trim().startsWith("{") ? (JSON.parse(text) as Rec) : null,
  };
}

export function createClient(
  baseUrl: string,
  defaults: Pick<ReqOpts, "token" | "cookie" | "origin"> = {},
) {
  const req = (p: string, o: ReqOpts = {}) =>
    httpRequest(baseUrl, p, { ...defaults, ...o });
  const go = async (
    m: string,
    p: string,
    c: number,
    b?: unknown,
    o?: ReqOpts,
  ) => {
    const r = await req(p, {
      ...o,
      method: m,
      ...(b !== undefined ? { body: b } : {}),
    });
    expect(r.status).toBe(c);
    return r;
  };
  const j = async (m: string, p: string, c = 200, b?: unknown, o?: ReqOpts) =>
    asRecord((await go(m, p, c, b, o)).json);
  const mcp = async (method: string, params?: Rec, q = "", h: StrMap = {}) => {
    const body = {
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1e5) + 1,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    const r = await req(`/mcp${q}`, {
      method: "POST",
      headers: { Accept: "application/json, text/event-stream", ...h },
      body,
    });
    return { status: r.status, json: r.json };
  };
  return {
    baseUrl,
    req,
    go,
    j,
    mcp,
    get: (p: string, c = 200, o?: ReqOpts) => j("GET", p, c, undefined, o),
    post: (p: string, b?: unknown, c = 200, o?: ReqOpts) =>
      j("POST", p, c, b, o),
    put: (p: string, b?: unknown, c = 200, o?: ReqOpts) => j("PUT", p, c, b, o),
    patch: (p: string, b?: unknown, c = 200, o?: ReqOpts) =>
      j("PATCH", p, c, b, o),
    del: (p: string, c = 200, o?: ReqOpts) => j("DELETE", p, c, undefined, o),
    mcpTool: async (name: string, args: Rec = {}, q = "", h: StrMap = {}) => {
      const r = await mcp("tools/call", { name, arguments: args }, q, h);
      expect(r.status).toBe(200);
      const res = asRecord(r.json?.result);
      expect(res.isError).not.toBe(true);
      return JSON.parse(String(asRecord(asArray(res.content)[0]).text)) as Rec;
    },
    mcpNames: async (
      method: string,
      key: string,
      field: string,
      q = "",
      h: StrMap = {},
    ) => {
      const r = await mcp(method, undefined, q, h);
      expect(r.status).toBe(200);
      return recs(asRecord(r.json?.result)[key])
        .map((e) => String(e[field]))
        .sort();
    },
    createKb: async (body: Rec, wsId = "ws-default") =>
      String(
        asRecord(
          (await j("POST", `/api/v1/workspaces/${wsId}/kbs`, 201, body)).kb,
        ).id,
      ),
    createKey: async (body: Rec, wsId = "ws-default") => {
      const r = await j(
        "POST",
        `/api/v1/workspaces/${wsId}/api-keys`,
        201,
        body,
      );
      return {
        id: String(asRecord(r.apiKey).id),
        secretKey: String(r.secretKey),
      };
    },
    putPage: (kbId: string, p: string, markdown: string, ex: Rec = {}) =>
      j("PUT", `/api/v1/kbs/${kbId}/pages/content`, 200, {
        path: p,
        markdown,
        ...ex,
      }),
    getPage: (kbId: string, p: string, o?: ReqOpts) =>
      j(
        "GET",
        `/api/v1/kbs/${kbId}/pages/content?path=${encodeURIComponent(p)}`,
        200,
        undefined,
        o,
      ),
    uploadSource: async (
      kbId: string,
      name: string,
      content: string,
      mimeType = "text/markdown",
    ) => {
      const r = await j("POST", `/api/v1/kbs/${kbId}/sources`, 201, {
        type: "upload",
        name,
        filename: name,
        mimeType,
        content,
      });
      return String(asRecord(r.source).id);
    },
    search: (kbId: string, query: string, ex: Rec = {}) =>
      j("POST", "/api/v1/search", 200, { kbId, query, ...ex }),
    chat: async (body: Rec) => {
      const r = await req("/api/v1/chat", { method: "POST", body });
      return { ...r, events: parseUiStreamEvents(r.text) };
    },
  };
}
export type ApiClient = ReturnType<typeof createClient>;

export class TestHarness {
  private readonly databases: Awaited<ReturnType<typeof createTestDatabase>>[] =
    [];
  private sharedCounts = {
    databases: 0,
    tempDirs: 0,
    runtimes: 0,
    servers: 0,
    procs: 0,
  };
  readonly tempDirs: string[] = [];
  readonly runtimes: ServerRuntime[] = [];
  readonly servers: Array<ReturnType<typeof Bun.serve>> = [];
  readonly procs: Subproc[] = [];

  tmpDir(prefix: string) {
    const d = mkdtempSync(path.join(os.tmpdir(), prefix));
    this.tempDirs.push(d);
    return d;
  }

  initGitRepo(prefix: string, files: StrMap, msg = "Seed repo") {
    const dir = this.tmpDir(prefix);
    for (const [rel, c] of Object.entries(files)) {
      const full = path.join(dir, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, c);
    }
    const cmds = [
      ["init"],
      ["config", "user.email", "ci@coding-agent.test"],
      ["config", "user.name", "CI Bot"],
      ["add", "."],
      ["commit", "-m", msg],
    ];
    for (const a of cmds)
      expect(
        Bun.spawnSync(["git", ...a], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        }).exitCode,
      ).toBe(0);
    return dir;
  }

  async database() {
    const db = await createTestDatabase();
    this.databases.push(db);
    return db.url;
  }

  async boot(prefix: string, envOverrides: StrMap = {}) {
    const dataDir = this.tmpDir(prefix);
    const runtime = await createServerRuntime(
      loadConfig({
        ...BOOT_ENV,
        DATA_DIR: dataDir,
        ...envOverrides,
        DATABASE_URL: await this.database(),
      }),
    );
    this.runtimes.push(runtime);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: runtime.app.fetch,
    });
    this.servers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    return {
      runtime,
      server,
      baseUrl,
      dataDir,
      client: createClient(baseUrl),
      setupOwner: async (
        email: string,
        name: string,
        password: string,
        workspaceName: string,
        ip = "10.0.0.1",
      ) => {
        const res = await httpRequest(baseUrl, "/api/v1/auth/setup", {
          method: "POST",
          headers: { "X-Forwarded-For": ip },
          body: { email, name, password, workspaceName },
        });
        expect(res.status).toBe(201);
        const cookie = extractSessionCookie(res.headers);
        return {
          res,
          cookie,
          user: asRecord(res.json?.user),
          workspace: asRecord(res.json?.workspace),
          client: createClient(baseUrl, { cookie, origin: baseUrl }),
        };
      },
    };
  }

  spawnServer(
    dataDir: string,
    databaseUrl: string,
    role: "all" | "api" | "worker",
    devApiKey: string,
    port?: number,
    extraEnv: StrMap = {},
  ) {
    const env = cleanEnv({
      NODE_ENV: "test",
      DATA_DIR: dataDir,
      DATABASE_URL: databaseUrl,
      DB_POOL_MAX: "4",
      SERVER_ROLE: role,
      DEV_API_KEY: devApiKey,
      LOG_LEVEL: "warn",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
      ...(port !== undefined ? { PORT: String(port) } : {}),
      ...extraEnv,
    });
    const proc = Bun.spawn(["bun", "run", "src/index.ts"], {
      cwd: SERVER_DIR,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env,
    });
    this.procs.push(proc);
    return proc;
  }

  markSharedBoots() {
    this.sharedCounts = {
      databases: this.databases.length,
      tempDirs: this.tempDirs.length,
      runtimes: this.runtimes.length,
      servers: this.servers.length,
      procs: this.procs.length,
    };
  }

  private async cleanupFrom(counts: typeof this.sharedCounts) {
    const procs = this.procs.splice(counts.procs);
    const servers = this.servers.splice(counts.servers);
    const runtimes = this.runtimes.splice(counts.runtimes);
    const databases = this.databases.splice(counts.databases);
    const tempDirs = this.tempDirs.splice(counts.tempDirs);
    const errors: unknown[] = [];
    const run = async (tasks: Promise<unknown>[]) => {
      for (const r of await Promise.allSettled(tasks)) {
        if (r.status === "rejected") errors.push(r.reason);
      }
    };
    await run(procs.map((p) => stopProcess(p)));
    for (const s of servers) s.stop(true);
    await run(runtimes.map((r) => r.close()));
    await run(databases.map((db) => db.drop()));
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Test harness cleanup failed");
  }

  async cleanupTestBoots() {
    await this.cleanupFrom(this.sharedCounts);
  }

  async cleanup() {
    this.sharedCounts = {
      databases: 0,
      tempDirs: 0,
      runtimes: 0,
      servers: 0,
      procs: 0,
    };
    await this.cleanupFrom(this.sharedCounts);
  }
}

export function cleanEnv(overrides: StrMap = {}, stripPrefix?: string) {
  const env: StrMap = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && (!stripPrefix || !k.startsWith(stripPrefix)))
      env[k] = v;
  return Object.assign(env, overrides);
}

export function reservePort() {
  const s = Bun.serve({ port: 0, fetch: () => new Response("ok") });
  const port = s.port;
  s.stop(true);
  if (typeof port !== "number")
    throw new Error("Failed to allocate an ephemeral TCP port");
  return port;
}

export async function stopProcess(proc: Subproc) {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  const done = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(5_000).then(() => false),
  ]);
  if (!done && proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

export async function waitForHttp(url: string, timeoutMs = 20_000) {
  let err: unknown;
  for (const end = Date.now() + timeoutMs; Date.now() < end;) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
      err = new Error(`HTTP ${r.status}`);
    } catch (e) {
      err = e;
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(err)}`);
}

export function runCliSync(
  args: string[],
  configDir: string,
  cwd: string,
  extraEnv: StrMap = {},
) {
  const env = cleanEnv({
    OKFKB_CONFIG_DIR: configDir,
    NO_COLOR: "1",
    ...extraEnv,
  });
  const r = Bun.spawnSync(["node", CLI_BIN, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: r.exitCode,
    stdout: new TextDecoder().decode(r.stdout),
    stderr: new TextDecoder().decode(r.stderr),
  };
}

export async function runCliAsync(args: string[], cwd: string, env: StrMap) {
  const p = Bun.spawn(["node", CLI_BIN, ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    p.exited,
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

export const okfPage = (
  fm: Record<string, string | string[]>,
  title: string,
  body: string,
) =>
  `---\n${Object.entries(fm)
    .map(([k, v]) =>
      Array.isArray(v)
        ? `${k}:\n${v.map((x) => `  - ${x}`).join("\n")}`
        : `${k}: ${v}`,
    )
    .join("\n")}\n---\n\n# ${title}\n\n${body}\n`;

export const mdDoc = (
  type: string,
  title: string,
  description: string,
  body: string,
  status = "stable",
  extra: Record<string, string | string[]> = {},
) => okfPage({ type, title, description, status, ...extra }, title, body);
