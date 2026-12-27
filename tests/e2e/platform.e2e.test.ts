import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FsOkfStorage,
  listWikiConceptPaths,
  validateOkfFrontmatter,
} from "../../packages/okf-core/dist/index.js";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const SERVER_DIR = path.join(REPO_ROOT, "apps/server");
const CLI_BIN = path.join(REPO_ROOT, "apps/cli/dist/index.js");
const DEV_API_KEY = "okf_dev_e2e_key";

interface SpawnedProcess {
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  label: string;
}

const activeProcesses: SpawnedProcess[] = [];
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function reservePort(): number {
  const probe = Bun.serve({
    port: 0,
    fetch() {
      return new Response("ok");
    },
  });
  const port = probe.port;
  if (typeof port !== "number") {
    throw new Error("Failed to allocate an ephemeral TCP port");
  }
  probe.stop(true);
  return port;
}

function spawnServer(options: {
  label: string;
  dataDir: string;
  role: "all" | "api" | "worker";
  port?: number;
  extraEnv?: Record<string, string>;
}): Bun.Subprocess<"ignore", "pipe", "pipe"> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.DATA_DIR = options.dataDir;
  env.SERVER_ROLE = options.role;
  env.DEV_API_KEY = DEV_API_KEY;
  env.LOG_LEVEL = "warn";
  env.ANTHROPIC_API_KEY = "";
  env.DOCREADER_URL = "";
  env.REDIS_URL = "";
  if (options.port !== undefined) {
    env.PORT = String(options.port);
  }
  if (options.extraEnv) {
    Object.assign(env, options.extraEnv);
  }

  const proc = Bun.spawn(["bun", "run", "src/index.ts"], {
    cwd: SERVER_DIR,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  activeProcesses.push({ proc, label: options.label });
  return proc;
}

async function stopProcess(
  proc: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">,
): Promise<void> {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  const exited = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(5_000).then(() => false),
  ]);
  if (!exited && proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
}

async function apiRequest(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    apiKey?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{
  status: number;
  headers: Headers;
  text: string;
  json: Record<string, unknown> | null;
}> {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };
  const key = options.apiKey ?? DEV_API_KEY;
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text.trim().startsWith("{")) {
    json = JSON.parse(text) as Record<string, unknown>;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function runCli(
  args: string[],
  configDir: string,
  cwd: string,
): { exitCode: number; stdout: string; stderr: string } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.OKFKB_CONFIG_DIR = configDir;
  env.NO_COLOR = "1";

  const result = Bun.spawnSync(["node", CLI_BIN, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

async function runCliAsync(
  args: string[],
  configDir: string,
  cwd: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.OKFKB_CONFIG_DIR = configDir;
  env.NO_COLOR = "1";

  const proc = Bun.spawn(["node", CLI_BIN, ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected JSON object, got ${typeof value}`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected JSON array, got ${typeof value}`);
  }
  return value;
}

afterAll(async () => {
  for (const entry of activeProcesses) {
    await stopProcess(entry.proc);
  }
  activeProcesses.length = 0;
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

describe("OKF-KB platform system E2E", () => {
  let rootTmpDir = "";
  let dataDir = "";
  let cliConfigDir = "";
  let logFilePath = "";
  let baseUrl = "";
  let kbId = "";
  let topHitPage = "";
  let topHitSection = "";

  beforeAll(async () => {
    rootTmpDir = createTempDir("okfkb-e2e-main-");
    dataDir = path.join(rootTmpDir, "data");
    cliConfigDir = path.join(rootTmpDir, "cli-config");
    logFilePath = path.join(rootTmpDir, "server.ndjson");

    const migrateEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) migrateEnv[k] = v;
    }
    migrateEnv.DATA_DIR = dataDir;
    migrateEnv.STORAGE_MODE = "sqlite";
    migrateEnv.LOG_LEVEL = "info";

    const firstMigrate = Bun.spawnSync(["bun", "run", "db:migrate"], {
      cwd: REPO_ROOT,
      env: migrateEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const firstStdout = new TextDecoder().decode(firstMigrate.stdout);
    expect(firstMigrate.exitCode).toBe(0);
    const firstLogLine = firstStdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.msg === "database_migrations_complete");
    expect(firstLogLine).toBeDefined();
    expect(asArray(firstLogLine?.applied)).toEqual([
      "0001_initial",
      "0002_audit_logs",
      "0003_audit_trace_id",
      "0004_performance_indexes",
      "0005_external_sync",
      "0006_pure_okf_sections",
      "0007_users_auth_rbac",
      "0008_chat_and_qa_profile",
      "0009_kb_proposals",
      "0010_hybrid_embeddings",
      "0011_faq_usage",
    ]);
    expect(asArray(firstLogLine?.skipped)).toHaveLength(0);

    const secondMigrate = Bun.spawnSync(["bun", "run", "db:migrate"], {
      cwd: REPO_ROOT,
      env: migrateEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const secondStdout = new TextDecoder().decode(secondMigrate.stdout);
    expect(secondMigrate.exitCode).toBe(0);
    const secondLogLine = secondStdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.msg === "database_migrations_complete");
    expect(secondLogLine).toBeDefined();
    expect(asArray(secondLogLine?.applied)).toHaveLength(0);
    expect(asArray(secondLogLine?.skipped)).toEqual([
      "0001_initial",
      "0002_audit_logs",
      "0003_audit_trace_id",
      "0004_performance_indexes",
      "0005_external_sync",
      "0006_pure_okf_sections",
      "0007_users_auth_rbac",
      "0008_chat_and_qa_profile",
      "0009_kb_proposals",
      "0010_hybrid_embeddings",
      "0011_faq_usage",
    ]);

    const port = reservePort();
    baseUrl = `http://127.0.0.1:${port}`;
    spawnServer({
      label: "main-all",
      dataDir,
      role: "all",
      port,
      extraEnv: {
        LOG_LEVEL: "info",
        LOG_FILE: logFilePath,
        MAX_JSON_BODY_BYTES: "65536",
      },
    });
    await waitForHttp(`${baseUrl}/health/ready`);
  }, 30_000);

  test("health probes, OpenAPI 3.1, docs, security headers, X-Request-Id, and error envelope", async () => {
    const reqId = "e2e-trace-req-001";

    const health = await apiRequest(baseUrl, "/health", {
      apiKey: "",
      headers: { "X-Request-Id": reqId },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("x-request-id")).toBe(reqId);
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect(health.headers.get("cross-origin-resource-policy")).toBe(
      "same-origin",
    );
    expect(health.json?.status).toBe("ok");
    expect(health.json?.runtime).toBe("bun");

    const live = await apiRequest(baseUrl, "/health/live", { apiKey: "" });
    expect(live.status).toBe(200);
    expect(live.json?.status).toBe("ok");
    expect(typeof live.json?.uptimeSeconds).toBe("number");

    const ready = await apiRequest(baseUrl, "/health/ready", { apiKey: "" });
    expect(ready.status).toBe(200);
    expect(ready.json?.runtime).toBe("bun");
    expect(ready.json?.role).toBe("all");
    const checks = asRecord(ready.json?.checks);
    const dbCheck = asRecord(checks.database);
    expect(dbCheck.ok).toBe(true);
    expect(typeof dbCheck.latencyMs).toBe("number");
    const objectStoreCheck = asRecord(checks.objectStore);
    expect(objectStoreCheck.ok).toBe(true);
    expect(objectStoreCheck.backend).toBe("local");

    const openapi = await apiRequest(baseUrl, "/openapi.json", { apiKey: "" });
    expect(openapi.status).toBe(200);
    expect(openapi.json?.openapi).toBe("3.1.0");
    const paths = asRecord(openapi.json?.paths);
    expect(paths["/health/ready"]).toBeDefined();
    expect(paths["/api/v1/search"]).toBeDefined();
    expect(paths["/api/v1/workspaces/{wsId}/audit-logs"]).toBeDefined();
    expect(paths["/api/v1/workspaces/{wsId}/overview"]).toBeDefined();
    expect(paths["/api/v1/workspaces/{wsId}/members/{memberId}"]).toBeDefined();
    expect(paths["/mcp"]).toBeDefined();

    const docs = await apiRequest(baseUrl, "/docs", { apiKey: "" });
    expect(docs.status).toBe(200);
    expect(docs.headers.get("content-type")).toContain("text/html");
    expect(docs.text).toContain("/openapi.json");

    const missing = await apiRequest(baseUrl, "/api/v1/does-not-exist", {
      headers: { "X-Request-Id": "e2e-404-trace" },
    });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-request-id")).toBe("e2e-404-trace");
    const errBody = asRecord(missing.json?.error);
    expect(errBody.code).toBe("not_found");
    expect(typeof errBody.message).toBe("string");
    expect(errBody.requestId).toBe("e2e-404-trace");
  });

  test("workspace API key RBAC enforcement and enterprise audit logs", async () => {
    const createKey = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        headers: { "X-Request-Id": "e2e-create-viewer-key" },
        body: { name: "E2E Viewer Key", role: "viewer" },
      },
    );
    expect(createKey.status).toBe(201);
    const apiKeyRecord = asRecord(createKey.json?.apiKey);
    const keyId = String(apiKeyRecord.id);
    const viewerSecret = String(createKey.json?.secretKey);
    expect(viewerSecret.length).toBeGreaterThan(10);

    const viewerRead = await apiRequest(baseUrl, "/api/v1/workspaces", {
      apiKey: viewerSecret,
    });
    expect(viewerRead.status).toBe(200);

    const viewerWrite = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        apiKey: viewerSecret,
        headers: { "X-Request-Id": "e2e-rbac-403" },
        body: { name: "Forbidden KB", mode: "hybrid" },
      },
    );
    expect(viewerWrite.status).toBe(403);
    const forbiddenErr = asRecord(viewerWrite.json?.error);
    expect(forbiddenErr.requestId).toBe("e2e-rbac-403");

    const viewerAudit = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/audit-logs",
      { apiKey: viewerSecret },
    );
    expect(viewerAudit.status).toBe(403);

    const adminAudit = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/audit-logs?limit=20",
    );
    expect(adminAudit.status).toBe(200);
    const logs = asArray(adminAudit.json?.logs).map(asRecord);
    const createAudit = logs.find(
      (entry) =>
        entry.action === "api_key.create" && entry.resourceId === keyId,
    );
    expect(createAudit).toBeDefined();
    expect(createAudit?.requestId).toBe("e2e-create-viewer-key");

    const revoke = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/api-keys/${keyId}`,
      { method: "DELETE" },
    );
    expect(revoke.status).toBe(200);

    const afterRevoke = await apiRequest(baseUrl, "/api/v1/workspaces", {
      apiKey: viewerSecret,
    });
    expect(afterRevoke.status).toBe(401);
  });

  test("compiled okfkb CLI flow: login, doctor, kb create, push --compile, EN/ZH search, read, ask SSE, audit, pull OKF v0.3, mcp serve", async () => {
    const docsInputDir = path.join(rootTmpDir, "docs-input");
    const pullOutDir = path.join(rootTmpDir, "okf-export");
    await Bun.write(
      path.join(docsInputDir, "auth-and-retrieval.md"),
      `# Authentication and Retrieval Architecture

## Token Verification Flow

Requests authenticate with workspace-scoped HMAC-SHA256 API keys via Bearer or X-API-Key headers.
RBAC enforces viewer, editor, admin, and owner permissions on all endpoints.

## Distributed Cache and OKF Section Search

系统采用分布式缓存架构与纯 OKF 章节检索，结合 BM25 倒排权重与中文三元组精准定位章节。
`,
    );
    await Bun.write(
      path.join(docsInputDir, "operations-runbook.md"),
      `# Operations Runbook

## Split API and Worker Topology

API pods serve HTTP and Remote MCP while worker pods claim pending compile jobs from SQLite or PostgreSQL.

## 中文治理与审计

所有知识库变更都会写入企业级审计日志并保留完整的 Git 版本历史。
`,
    );

    const login = runCli(
      [
        "login",
        "--server",
        baseUrl,
        "--api-key",
        DEV_API_KEY,
        "--workspace",
        "ws-default",
      ],
      cliConfigDir,
      rootTmpDir,
    );
    expect(login.exitCode).toBe(0);

    const doctor = runCli(["doctor", "--json"], cliConfigDir, rootTmpDir);
    expect(doctor.exitCode).toBe(0);
    const doctorJson = JSON.parse(doctor.stdout) as Record<string, unknown>;
    expect(doctorJson.ok).toBe(true);
    const doctorChecks = asArray(doctorJson.checks).map(asRecord);
    expect(doctorChecks.find((c) => c.name === "database")?.status).toBe(
      "pass",
    );
    expect(doctorChecks.find((c) => c.name === "mcp")?.status).toBe("pass");

    const createKb = runCli(
      [
        "kb",
        "create",
        "E2E System KB",
        "--mode",
        "hybrid",
        "--description",
        "System E2E verification KB",
      ],
      cliConfigDir,
      rootTmpDir,
    );
    expect(createKb.exitCode).toBe(0);
    const kbMatch = createKb.stdout.match(/kb_[a-zA-Z0-9]+/);
    expect(kbMatch).not.toBeNull();
    kbId = kbMatch?.[0] ?? "";

    const useKb = runCli(["kb", "use", kbId], cliConfigDir, rootTmpDir);
    expect(useKb.exitCode).toBe(0);

    const push = runCli(
      ["push", docsInputDir, "--compile"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(push.exitCode).toBe(0);
    expect(push.stdout).toContain("Pushed 2 source(s)");

    const enSearch = runCli(
      ["search", "authentication", "--json"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(enSearch.exitCode).toBe(0);
    const enJson = JSON.parse(enSearch.stdout) as Record<string, unknown>;
    const enResults = asArray(enJson.results).map(asRecord);
    expect(enResults.length).toBeGreaterThan(0);
    topHitPage = String(enResults[0].page);
    topHitSection = String(enResults[0].section);

    const zhSearch = runCli(
      ["search", "分布式缓存架构", "--mode", "bm25", "--json"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(zhSearch.exitCode).toBe(0);
    const zhJson = JSON.parse(zhSearch.stdout) as Record<string, unknown>;
    expect(asArray(zhJson.results).length).toBeGreaterThan(0);

    const exactSearch = runCli(
      ["search", "HMAC-SHA256", "--mode", "exact", "--json"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(exactSearch.exitCode).toBe(0);
    const exactJson = JSON.parse(exactSearch.stdout) as Record<string, unknown>;
    expect(asArray(exactJson.results).length).toBeGreaterThan(0);

    const readRes = runCli(
      ["read", `${topHitPage}#${topHitSection}`, "--provenance", "--json"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(readRes.exitCode).toBe(0);
    const readJson = JSON.parse(readRes.stdout) as Record<string, unknown>;
    expect(readJson.kbId).toBe(kbId);
    expect(asArray(readJson.sections).length).toBeGreaterThan(0);
    const provenance = asRecord(readJson.provenance);
    expect(asArray(provenance.sources).length).toBeGreaterThan(0);
    expect(asArray(provenance.claims).length).toBeGreaterThan(0);

    const askRes = runCli(
      ["ask", "How does token verification work?"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(askRes.exitCode).toBe(0);
    expect(askRes.stdout).toContain("kb_search");
    expect(askRes.stdout.trim().length).toBeGreaterThan(40);

    const auditRes = runCli(["audit", "--json"], cliConfigDir, rootTmpDir);
    expect(auditRes.exitCode).toBe(0);
    const auditJson = JSON.parse(auditRes.stdout) as Record<string, unknown>;
    const auditActions = asArray(auditJson.logs).map((entry) =>
      String(asRecord(entry).action),
    );
    expect(auditActions).toContain("kb.create");
    expect(auditActions).toContain("source.create");
    expect(auditActions).toContain("compile.trigger");

    const pullRes = runCli(
      ["pull", pullOutDir, "--format", "okf"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(pullRes.exitCode).toBe(0);
    const rootIndexText = await Bun.file(
      path.join(pullOutDir, "index.md"),
    ).text();
    expect(rootIndexText).toMatch(/okf_version:\s*["']?0\.3["']?/);

    const exportedStorage = new FsOkfStorage(pullOutDir);
    const conceptPaths = await listWikiConceptPaths(exportedStorage, "/");
    expect(conceptPaths.length).toBeGreaterThanOrEqual(2);
    for (const rel of conceptPaths) {
      const md = await exportedStorage.read(rel);
      const validation = validateOkfFrontmatter(md);
      expect(validation.valid).toBe(true);
    }

    const mcpEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) mcpEnv[k] = v;
    }
    mcpEnv.OKFKB_CONFIG_DIR = cliConfigDir;

    const mcpProc = Bun.spawn(["node", CLI_BIN, "mcp", "serve"], {
      cwd: rootTmpDir,
      env: mcpEnv,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const reader = mcpProc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const responses = new Map<number, Record<string, unknown>>();
    const waiters = new Map<number, (msg: Record<string, unknown>) => void>();

    const pumpStdout = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          if (typeof msg.id === "number") {
            const waiter = waiters.get(msg.id);
            if (waiter) {
              waiters.delete(msg.id);
              waiter(msg);
            } else {
              responses.set(msg.id, msg);
            }
          }
        }
      }
    })();

    const sendRpc = async (
      id: number,
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<Record<string, unknown>> => {
      const existing = responses.get(id);
      if (existing) {
        responses.delete(id);
        return existing;
      }
      const promise = new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          const timer = setTimeout(() => {
            waiters.delete(id);
            reject(new Error(`MCP RPC timeout for ${method}`));
          }, 15_000);
          waiters.set(id, (msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
        },
      );
      mcpProc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
      return promise;
    };

    try {
      const initRes = await sendRpc(1, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "okfkb-e2e", version: "1.0.0" },
      });
      expect(asRecord(initRes.result).serverInfo).toBeDefined();

      mcpProc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      const listRes = await sendRpc(2, "tools/list");
      const toolNames = asArray(asRecord(listRes.result).tools)
        .map((tool) => String(asRecord(tool).name))
        .sort();
      expect(toolNames).toEqual([
        "kb_ask",
        "kb_begin",
        "kb_check_diff",
        "kb_check_duplicate",
        "kb_compile_status",
        "kb_context",
        "kb_fact_sweep",
        "kb_finish",
        "kb_ingest_source",
        "kb_inspect_page_claims",
        "kb_list_faqs",
        "kb_list_kbs",
        "kb_list_proposals",
        "kb_list_workspaces",
        "kb_next_page",
        "kb_propose_page",
        "kb_read",
        "kb_read_batch",
        "kb_search",
        "kb_submit_page",
        "kb_submit_plan",
      ]);

      const searchCall = await sendRpc(3, "tools/call", {
        name: "kb_search",
        arguments: { kbId, query: "authentication" },
      });
      const searchResult = asRecord(searchCall.result);
      expect(searchResult.isError).not.toBe(true);
      const searchPayload = JSON.parse(
        String(asRecord(asArray(searchResult.content)[0]).text),
      ) as Record<string, unknown>;
      const mcpHits = asArray(searchPayload.results).map(asRecord);
      expect(mcpHits.length).toBeGreaterThan(0);

      const readCall = await sendRpc(4, "tools/call", {
        name: "kb_read",
        arguments: {
          kbId,
          page: String(mcpHits[0].page),
          sections: [String(mcpHits[0].section)],
          includeProvenance: true,
        },
      });
      const readResult = asRecord(readCall.result);
      expect(readResult.isError).not.toBe(true);
      const readPayload = JSON.parse(
        String(asRecord(asArray(readResult.content)[0]).text),
      ) as Record<string, unknown>;
      expect(readPayload.kbId).toBe(kbId);
      expect(asArray(readPayload.sections).length).toBeGreaterThan(0);
      expect(readPayload.provenance).toBeDefined();
    } finally {
      await stopProcess(mcpProc);
      await pumpStdout.catch(() => undefined);
    }

    const sourcesRes = await apiRequest(baseUrl, `/api/v1/kbs/${kbId}/sources`);
    expect(sourcesRes.status).toBe(200);
    const sourcesList = asArray(sourcesRes.json?.sources).map(asRecord);
    expect(sourcesList.length).toBeGreaterThanOrEqual(2);
    const authSource =
      sourcesList.find((entry) =>
        String(entry.name).toLowerCase().includes("auth"),
      ) ?? sourcesList[0];
    const authSourceId = String(authSource.id);

    const chunksRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/sources/${authSourceId}/chunks?page=1&pageSize=1&q=HMAC`,
    );
    expect(chunksRes.status).toBe(200);
    expect(asRecord(chunksRes.json?.source).id).toBe(authSourceId);
    const chunksList = asArray(chunksRes.json?.chunks).map(asRecord);
    expect(chunksList.length).toBe(1);
    expect(String(chunksList[0].content)).toContain("HMAC");
    const chunksPage = asRecord(chunksRes.json?.pagination);
    expect(chunksPage.page).toBe(1);
    expect(chunksPage.pageSize).toBe(1);
    expect(Number(chunksPage.total)).toBeGreaterThanOrEqual(1);

    const missingSourceChunks = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/sources/src_missing_e2e/chunks`,
    );
    expect(missingSourceChunks.status).toBe(404);
  }, 45_000);

  test("Git page revision lifecycle: edit -> history -> unified diff -> rollback", async () => {
    expect(kbId).not.toBe("");
    expect(topHitPage).not.toBe("");

    const initial = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/content?path=${encodeURIComponent(topHitPage)}`,
    );
    expect(initial.status).toBe(200);
    const initialEtag = initial.headers.get("etag");
    expect(initialEtag).toBeTruthy();
    expect(initial.headers.get("cache-control")).toContain("no-cache");

    const notModifiedPage = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/content?path=${encodeURIComponent(topHitPage)}`,
      { headers: { "If-None-Match": String(initialEtag) } },
    );
    expect(notModifiedPage.status).toBe(304);

    for (const cacheablePath of [
      `/api/v1/kbs/${kbId}/pages`,
      `/api/v1/kbs/${kbId}/graph`,
      `/api/v1/kbs/${kbId}/export/okf`,
    ]) {
      const first = await apiRequest(baseUrl, cacheablePath);
      expect(first.status).toBe(200);
      const etag = first.headers.get("etag");
      expect(etag).toBeTruthy();
      const second = await apiRequest(baseUrl, cacheablePath, {
        headers: { "If-None-Match": String(etag) },
      });
      expect(second.status).toBe(304);
    }

    const originalMd = String(asRecord(initial.json?.page).markdown);

    const marker = "## E2E Revision Marker";
    const editedMd = `${originalMd}\n\n${marker}\n\nAdded for unified diff and rollback E2E test.\n`;
    const saveRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/content`,
      {
        method: "PUT",
        body: {
          path: topHitPage,
          markdown: editedMd,
          commitMessage: "E2E edit revision test",
        },
      },
    );
    expect(saveRes.status).toBe(200);
    expect(String(asRecord(saveRes.json?.page).markdown)).toContain(marker);

    const afterEdit = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/content?path=${encodeURIComponent(topHitPage)}`,
      { headers: { "If-None-Match": String(initialEtag) } },
    );
    expect(afterEdit.status).toBe(200);
    expect(afterEdit.headers.get("etag")).not.toBe(initialEtag);
    expect(String(asRecord(afterEdit.json?.page).markdown)).toContain(marker);

    const historyRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/history?path=${encodeURIComponent(topHitPage)}`,
    );
    expect(historyRes.status).toBe(200);
    const revisions = asArray(historyRes.json?.revisions).map(asRecord);
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    const headSha = String(revisions[0].sha);
    const prevSha = String(revisions[1].sha);

    const diffRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/diff?path=${encodeURIComponent(topHitPage)}&from=${encodeURIComponent(prevSha)}&to=${encodeURIComponent(headSha)}`,
    );
    expect(diffRes.status).toBe(200);
    const diffObj = asRecord(diffRes.json?.diff);
    expect(String(diffObj.unifiedDiff)).toContain(marker);
    expect(Number(diffObj.additions)).toBeGreaterThan(0);

    const rollbackRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${kbId}/pages/rollback`,
      {
        method: "POST",
        body: {
          path: topHitPage,
          targetSha: prevSha,
          message: "E2E rollback verification",
        },
      },
    );
    expect(rollbackRes.status).toBe(200);
    expect(String(asRecord(rollbackRes.json?.page).markdown)).not.toContain(
      marker,
    );
  });

  test("split SERVER_ROLE=api + SERVER_ROLE=worker two-process compile handoff", async () => {
    const splitDir = createTempDir("okfkb-e2e-split-");
    const splitDataDir = path.join(splitDir, "data");
    const apiPort = reservePort();
    const apiUrl = `http://127.0.0.1:${apiPort}`;

    const apiProc = spawnServer({
      label: "split-api",
      dataDir: splitDataDir,
      role: "api",
      port: apiPort,
    });
    await waitForHttp(`${apiUrl}/health/ready`);

    const ready = await apiRequest(apiUrl, "/health/ready", { apiKey: "" });
    expect(ready.status).toBe(200);
    expect(ready.json?.role).toBe("api");

    const kbCreate = await apiRequest(
      apiUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        body: { name: "Split Topology KB", mode: "docs" },
      },
    );
    expect(kbCreate.status).toBe(201);
    const splitKbId = String(asRecord(kbCreate.json?.kb).id);

    const srcCreate = await apiRequest(
      apiUrl,
      `/api/v1/kbs/${splitKbId}/sources`,
      {
        method: "POST",
        body: {
          type: "upload",
          name: "Worker Handoff Spec",
          filename: "worker-handoff.md",
          content:
            "# Worker Handoff Spec\n\n## Queue Isolation\n\nAPI instances enqueue pending jobs while dedicated worker processes compile OKF v0.3 pages.\n",
          mimeType: "text/markdown",
        },
      },
    );
    expect(srcCreate.status).toBe(201);

    const compileTrigger = await apiRequest(
      apiUrl,
      `/api/v1/kbs/${splitKbId}/compile`,
      {
        method: "POST",
        body: { mode: "full" },
      },
    );
    expect(compileTrigger.status).toBe(202);
    const jobId = String(asRecord(compileTrigger.json?.job).id);
    expect(asRecord(compileTrigger.json?.job).status).toBe("pending");

    await Bun.sleep(400);
    const beforeWorker = await apiRequest(apiUrl, `/api/v1/jobs/${jobId}`);
    expect(beforeWorker.status).toBe(200);
    expect(asRecord(beforeWorker.json?.job).status).toBe("pending");

    const workerProc = spawnServer({
      label: "split-worker",
      dataDir: splitDataDir,
      role: "worker",
      extraEnv: { WORKER_POLL_MS: "150" },
    });

    const deadline = Date.now() + 20_000;
    let finalStatus = "pending";
    while (Date.now() < deadline) {
      const polled = await apiRequest(apiUrl, `/api/v1/jobs/${jobId}`);
      finalStatus = String(asRecord(polled.json?.job).status);
      if (finalStatus === "complete" || finalStatus === "failed") break;
      await Bun.sleep(200);
    }
    expect(finalStatus).toBe("complete");

    const pagesRes = await apiRequest(apiUrl, `/api/v1/kbs/${splitKbId}/pages`);
    expect(pagesRes.status).toBe(200);
    expect(asArray(pagesRes.json?.pages).length).toBeGreaterThanOrEqual(2);

    const searchRes = await apiRequest(apiUrl, "/api/v1/search", {
      method: "POST",
      body: { kbId: splitKbId, query: "Queue Isolation" },
    });
    expect(searchRes.status).toBe(200);
    expect(asArray(searchRes.json?.results).length).toBeGreaterThan(0);

    await stopProcess(workerProc);
    await stopProcess(apiProc);
  }, 30_000);

  test("common foundation: traceparent, NDJSON spans, pagination, idempotency, error guards, and fail-fast config", async () => {
    const incomingTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const incomingTraceparent = `00-${incomingTraceId}-00f067aa0ba902b7-01`;

    const badPayload = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        headers: {
          "X-Request-Id": "e2e-validation-001",
          traceparent: incomingTraceparent,
        },
        body: { name: "", mode: "invalid-mode" },
      },
    );
    expect(badPayload.status).toBe(400);
    expect(badPayload.headers.get("x-api-version")).toBe("v1");
    expect(badPayload.headers.get("x-request-id")).toBe("e2e-validation-001");
    expect(badPayload.headers.get("traceparent")).toMatch(
      new RegExp(`^00-${incomingTraceId}-[0-9a-f]{16}-01$`),
    );
    const badErr = asRecord(badPayload.json?.error);
    expect(["validation_error", "bad_request"]).toContain(String(badErr.code));
    expect(badErr.requestId).toBe("e2e-validation-001");
    expect(badErr.traceId).toBe(incomingTraceId);

    const tooLarge = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        body: { name: "Large KB", description: "x".repeat(70_000) },
      },
    );
    expect(tooLarge.status).toBe(413);
    expect(asRecord(tooLarge.json?.error).code).toBe("payload_too_large");

    const idemKey = `e2e-idem-${Date.now()}`;
    const idemBody = {
      name: "Idempotent E2E KB",
      mode: "docs",
      description: "Created once via Idempotency-Key",
    };
    const firstCreate = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        headers: {
          "Idempotency-Key": idemKey,
          traceparent: incomingTraceparent,
        },
        body: idemBody,
      },
    );
    expect(firstCreate.status).toBe(201);
    const firstKbId = String(asRecord(firstCreate.json?.kb).id);

    const replayCreate = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        headers: { "Idempotency-Key": idemKey },
        body: idemBody,
      },
    );
    expect(replayCreate.status).toBe(201);
    expect(replayCreate.headers.get("idempotency-replayed")).toBe("true");
    expect(String(asRecord(replayCreate.json?.kb).id)).toBe(firstKbId);

    const conflictCreate = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        headers: { "Idempotency-Key": idemKey },
        body: { name: "Different Payload KB", mode: "code" },
      },
    );
    expect(conflictCreate.status).toBe(409);
    expect(asRecord(conflictCreate.json?.error).code).toBe("conflict");

    const auditPage1 = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/audit-logs?page=1&pageSize=2&sortOrder=desc",
    );
    expect(auditPage1.status).toBe(200);
    const page1Logs = asArray(auditPage1.json?.logs).map(asRecord);
    expect(page1Logs.length).toBeLessThanOrEqual(2);
    const page1Meta = asRecord(auditPage1.json?.pagination);
    expect(page1Meta.page).toBe(1);
    expect(page1Meta.pageSize).toBe(2);
    expect(Number(page1Meta.total)).toBeGreaterThanOrEqual(3);
    expect(page1Meta.hasNext).toBe(true);
    expect(typeof page1Meta.nextCursor).toBe("string");
    const tracedAudit = page1Logs.find(
      (entry) => entry.action === "kb.create" && entry.resourceId === firstKbId,
    );
    expect(tracedAudit?.traceId).toBe(incomingTraceId);

    const cliAuditPaginated = runCli(
      ["audit", "--page", "1", "--page-size", "2", "--sort-order", "desc"],
      cliConfigDir,
      rootTmpDir,
    );
    expect(cliAuditPaginated.exitCode).toBe(0);
    expect(cliAuditPaginated.stdout).toMatch(/Page 1\/\d+ \(total \d+\)/);

    const kbsPage = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs?page=1&pageSize=1&sortOrder=desc",
    );
    expect(kbsPage.status).toBe(200);
    expect(asArray(kbsPage.json?.kbs)).toHaveLength(1);
    expect(asRecord(kbsPage.json?.pagination).hasNext).toBe(true);

    const logText = await Bun.file(logFilePath).text();
    expect(logText).not.toContain(DEV_API_KEY);
    const logEntries = logText
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      logEntries.some(
        (entry) =>
          entry.traceId === incomingTraceId &&
          entry.requestId === "e2e-validation-001",
      ),
    ).toBe(true);
    const spanNames = new Set(
      logEntries
        .filter((entry) => entry.event === "span")
        .map((entry) => String(entry.spanName)),
    );
    expect(spanNames.has("kb.compile")).toBe(true);
    expect(spanNames.has("kb.search")).toBe(true);
    expect(spanNames.has("kb.read")).toBe(true);

    const badEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) badEnv[k] = v;
    }
    badEnv.STORAGE_MODE = "postgres";
    badEnv.DATABASE_URL = "";
    const badConfigRun = Bun.spawnSync(["bun", "run", "src/migrate.ts"], {
      cwd: SERVER_DIR,
      env: badEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(badConfigRun.exitCode).not.toBe(0);
    const badConfigErr = new TextDecoder().decode(badConfigRun.stderr);
    expect(badConfigErr).toContain("DATABASE_URL");
  });

  test("project console overview KPIs and workspace member add/update/remove lifecycle", async () => {
    const overview = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/overview",
    );
    expect(overview.status).toBe(200);
    expect(asRecord(overview.json?.workspace).id).toBe("ws-default");
    const summary = asRecord(overview.json?.summary);
    expect(Number(summary.kbCount)).toBeGreaterThanOrEqual(1);
    expect(Number(summary.totalPages)).toBeGreaterThanOrEqual(2);
    expect(Number(summary.totalSources)).toBeGreaterThanOrEqual(2);
    expect(Number(summary.memberCount)).toBeGreaterThanOrEqual(1);

    const overviewKbs = asArray(overview.json?.kbs).map(asRecord);
    const mainKb = overviewKbs.find((entry) => entry.id === kbId);
    expect(mainKb).toBeDefined();
    const kbStats = asRecord(mainKb?.stats);
    expect(Number(kbStats.pageCount)).toBeGreaterThanOrEqual(2);
    expect(Number(kbStats.sourceCount)).toBeGreaterThanOrEqual(2);
    expect(kbStats.lastJobStatus).toBe("complete");

    const wsDetails = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
    );
    expect(wsDetails.status).toBe(200);
    const existingMembers = asArray(wsDetails.json?.members).map(asRecord);
    const soleOwner = existingMembers.find((m) => m.role === "owner");
    expect(soleOwner).toBeDefined();

    const deleteLastOwner = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${String(soleOwner?.id)}`,
      { method: "DELETE" },
    );
    expect(deleteLastOwner.status).toBe(409);
    expect(asRecord(deleteLastOwner.json?.error).code).toBe("conflict");

    const addMember = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/members",
      {
        method: "POST",
        body: {
          email: "e2e-editor@okf-kb.local",
          name: "E2E Editor",
          role: "editor",
        },
      },
    );
    expect(addMember.status).toBe(201);
    const memberId = String(asRecord(addMember.json?.member).id);

    const updateRole = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${memberId}`,
      {
        method: "PATCH",
        body: { role: "admin" },
      },
    );
    expect(updateRole.status).toBe(200);
    expect(asRecord(updateRole.json?.member).role).toBe("admin");

    const removeMember = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${memberId}`,
      { method: "DELETE" },
    );
    expect(removeMember.status).toBe(200);
    expect(removeMember.json?.deleted).toBe(true);

    const auditAfterRemove = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/audit-logs?page=1&pageSize=20&sortOrder=desc",
    );
    expect(auditAfterRemove.status).toBe(200);
    const removeAudit = asArray(auditAfterRemove.json?.logs)
      .map(asRecord)
      .find(
        (entry) =>
          entry.action === "member.remove" && entry.resourceId === memberId,
      );
    expect(removeAudit).toBeDefined();

    const mcpHeaders = { Accept: "application/json, text/event-stream" };
    const scopedInit = await apiRequest(
      baseUrl,
      `/mcp?kbId=${encodeURIComponent(kbId)}`,
      {
        method: "POST",
        headers: mcpHeaders,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "okfkb-scoped-e2e", version: "1.0.0" },
          },
        },
      },
    );
    expect(scopedInit.status).toBe(200);
    expect(asRecord(asRecord(scopedInit.json?.result).serverInfo).name).toBe(
      "okf-kb-platform",
    );

    const scopedListKbs = await apiRequest(
      baseUrl,
      `/mcp?kbId=${encodeURIComponent(kbId)}`,
      {
        method: "POST",
        headers: mcpHeaders,
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "kb_list_kbs", arguments: {} },
        },
      },
    );
    expect(scopedListKbs.status).toBe(200);
    const scopedListResult = asRecord(scopedListKbs.json?.result);
    expect(scopedListResult.isError).not.toBe(true);
    const scopedKbsPayload = JSON.parse(
      String(asRecord(asArray(scopedListResult.content)[0]).text),
    ) as Record<string, unknown>;
    const scopedKbs = asArray(scopedKbsPayload.kbs).map(asRecord);
    expect(scopedKbs).toHaveLength(1);
    expect(scopedKbs[0].id).toBe(kbId);

    const scopedSearch = await apiRequest(
      baseUrl,
      `/mcp?kbId=${encodeURIComponent(kbId)}`,
      {
        method: "POST",
        headers: mcpHeaders,
        body: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "kb_search",
            arguments: { query: "authentication" },
          },
        },
      },
    );
    expect(scopedSearch.status).toBe(200);
    const scopedSearchResult = asRecord(scopedSearch.json?.result);
    expect(scopedSearchResult.isError).not.toBe(true);
    const scopedSearchPayload = JSON.parse(
      String(asRecord(asArray(scopedSearchResult.content)[0]).text),
    ) as Record<string, unknown>;
    const scopedHits = asArray(scopedSearchPayload.results).map(asRecord);
    expect(scopedHits.length).toBeGreaterThan(0);
    for (const hit of scopedHits) {
      expect(hit.kbId).toBe(kbId);
    }

    const headerScopedRead = await apiRequest(baseUrl, "/mcp", {
      method: "POST",
      headers: { ...mcpHeaders, "X-OKF-KB-Id": kbId },
      body: {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "kb_read",
          arguments: {
            page: topHitPage,
            sections: [topHitSection],
            includeProvenance: true,
          },
        },
      },
    });
    expect(headerScopedRead.status).toBe(200);
    const headerReadResult = asRecord(headerScopedRead.json?.result);
    expect(headerReadResult.isError).not.toBe(true);
    const headerReadPayload = JSON.parse(
      String(asRecord(asArray(headerReadResult.content)[0]).text),
    ) as Record<string, unknown>;
    expect(headerReadPayload.kbId).toBe(kbId);
    expect(asArray(headerReadPayload.sections).length).toBeGreaterThan(0);

    const headerCompileStatus = await apiRequest(baseUrl, "/mcp", {
      method: "POST",
      headers: { ...mcpHeaders, "X-OKF-KB-Id": kbId },
      body: {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "kb_compile_status", arguments: {} },
      },
    });
    expect(headerCompileStatus.status).toBe(200);
    const compileStatusResult = asRecord(headerCompileStatus.json?.result);
    expect(compileStatusResult.isError).not.toBe(true);
    const compileStatusPayload = JSON.parse(
      String(asRecord(asArray(compileStatusResult.content)[0]).text),
    ) as Record<string, unknown>;
    expect(asArray(compileStatusPayload.jobs).length).toBeGreaterThanOrEqual(1);
  });

  test("pluggable external sync (GitHub + GitLab + Feishu) -> auto OKF v0.3 compile -> canonical external sources", async () => {
    const mockUpstream = Bun.serve({
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/repos/acme/payments-docs") {
          return Response.json({
            id: 42,
            name: "payments-docs",
            full_name: "acme/payments-docs",
            default_branch: "main",
            html_url: "https://github.com/acme/payments-docs",
          });
        }
        if (pathname === "/repos/acme/payments-docs/commits/main") {
          return Response.json({ sha: "abc123def456" });
        }
        if (pathname === "/repos/acme/payments-docs/branches") {
          return Response.json([{ name: "main" }, { name: "release/v1" }]);
        }
        if (pathname === "/repos/acme/payments-docs/git/trees/abc123def456") {
          return Response.json({
            sha: "abc123def456",
            truncated: false,
            tree: [
              {
                path: "docs/settlement.md",
                type: "blob",
                sha: "blob-settlement-1",
                size: 240,
              },
            ],
          });
        }
        if (
          pathname === "/repos/acme/payments-docs/contents/docs/settlement.md"
        ) {
          const markdown =
            "# Cross-Border Settlement\n\n## Clearing Window\n\nCross-border clearing batches settle every T+1 business day with idempotent ledger entries.\n";
          return Response.json({
            path: "docs/settlement.md",
            sha: "blob-settlement-1",
            encoding: "base64",
            content: Buffer.from(markdown, "utf8").toString("base64"),
          });
        }
        if (pathname === "/api/v4/projects/9001") {
          return Response.json({
            id: 9001,
            name: "risk-engine",
            path_with_namespace: "core/risk-engine",
            default_branch: "main",
            web_url: "https://gitlab.internal/core/risk-engine",
          });
        }
        if (pathname === "/api/v4/projects/9001/repository/branches/main") {
          return Response.json({
            name: "main",
            commit: { id: "glcommit789" },
          });
        }
        if (pathname === "/api/v4/projects/9001/repository/tree") {
          return Response.json([
            {
              id: "glblob1",
              name: "fraud-rules.md",
              type: "blob",
              path: "docs/fraud-rules.md",
            },
          ]);
        }
        if (
          decodeURIComponent(pathname) ===
          "/api/v4/projects/9001/repository/files/docs/fraud-rules.md/raw"
        ) {
          return new Response(
            "# Risk Engine Rules\n\n## Velocity Limits\n\nGitLab velocity guardrails reject burst transactions exceeding merchant thresholds.\n",
            { status: 200, headers: { "Content-Type": "text/plain" } },
          );
        }
        if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
          return Response.json({
            code: 0,
            tenant_access_token: "t-mock-feishu-token",
            expire: 7200,
          });
        }
        if (pathname === "/open-apis/wiki/v2/spaces") {
          return Response.json({
            code: 0,
            data: {
              items: [
                {
                  space_id: "spc_ops_01",
                  name: "Ops Handbook",
                  description: "Internal operations handbook",
                },
              ],
              has_more: false,
            },
          });
        }
        if (pathname === "/open-apis/wiki/v2/spaces/spc_ops_01/nodes") {
          return Response.json({
            code: 0,
            data: {
              items: [
                {
                  space_id: "spc_ops_01",
                  node_token: "nod_kyc_01",
                  obj_token: "doc_kyc_01",
                  obj_type: "docx",
                  has_child: false,
                  title: "商户入网审核规范",
                  obj_edit_time: "1735200000",
                },
              ],
              has_more: false,
            },
          });
        }
        if (pathname === "/open-apis/docx/v1/documents/doc_kyc_01/blocks") {
          return Response.json({
            code: 0,
            data: {
              items: [
                {
                  block_id: "b1",
                  block_type: 1,
                  children: ["b2", "b3"],
                  page: {
                    elements: [{ text_run: { content: "商户入网审核规范" } }],
                  },
                },
                {
                  block_id: "b2",
                  parent_id: "b1",
                  block_type: 4,
                  heading2: {
                    elements: [{ text_run: { content: "风控复核流程" } }],
                  },
                },
                {
                  block_id: "b3",
                  parent_id: "b1",
                  block_type: 2,
                  text: {
                    elements: [
                      {
                        text_run: {
                          content:
                            "所有跨境商户在开通结算通道前必须完成合规风控复核与材料归档。",
                        },
                      },
                    ],
                  },
                },
              ],
              has_more: false,
            },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const upstreamOrigin = `http://127.0.0.1:${mockUpstream.port}`;
      const pluginsRes = await apiRequest(
        baseUrl,
        "/api/v1/connectors/plugins",
      );
      expect(pluginsRes.status).toBe(200);
      const pluginList = asArray(pluginsRes.json?.plugins).map(asRecord);
      const pluginIds = pluginList.map((p) => String(p.id)).sort();
      expect(pluginIds).toEqual(["feishu", "github", "gitlab", "lark"]);
      const ghPlugin = pluginList.find((p) => p.id === "github");
      const ghFieldGroups = new Set(
        asArray(ghPlugin?.configFields).map((f) => String(asRecord(f).group)),
      );
      expect(ghFieldGroups.has("auth")).toBe(true);
      expect(ghFieldGroups.has("scope")).toBe(true);
      expect(ghFieldGroups.has("advanced")).toBe(true);

      const cliPlugins = await runCliAsync(
        ["sync", "plugins", "--json"],
        cliConfigDir,
        rootTmpDir,
      );
      expect(cliPlugins.exitCode).toBe(0);
      const cliPluginsJson = JSON.parse(cliPlugins.stdout) as Record<
        string,
        unknown
      >;
      expect(asArray(cliPluginsJson.plugins)).toHaveLength(4);

      const syncKbRes = await apiRequest(
        baseUrl,
        "/api/v1/workspaces/ws-default/kbs",
        {
          method: "POST",
          body: { name: "External Sync KB", mode: "docs" },
        },
      );
      expect(syncKbRes.status).toBe(201);
      const syncKbId = String(asRecord(syncKbRes.json?.kb).id);

      const urlTestRes = await apiRequest(
        baseUrl,
        `/api/v1/kbs/${syncKbId}/sync-connections/test`,
        {
          method: "POST",
          body: {
            type: "github",
            config: {
              baseUrl: upstreamOrigin,
              repoUrl: "https://github.com/acme/payments-docs/tree/main/docs",
            },
          },
        },
      );
      expect(urlTestRes.status).toBe(200);
      expect(urlTestRes.json?.ok).toBe(true);
      const urlDetails = asRecord(urlTestRes.json?.details);
      expect(urlDetails.owner).toBe("acme");
      expect(urlDetails.repo).toBe("payments-docs");
      expect(urlDetails.defaultBranch).toBe("main");
      expect(asArray(urlDetails.pathPrefixes)).toEqual(["docs"]);

      const branchesRes = await apiRequest(
        baseUrl,
        `/api/v1/kbs/${syncKbId}/sync-connections/browse`,
        {
          method: "POST",
          body: {
            type: "github",
            config: {
              baseUrl: upstreamOrigin,
              repoUrl: "https://github.com/acme/payments-docs",
            },
            parentId: "__branches__",
          },
        },
      );
      expect(branchesRes.status).toBe(200);
      const branchItems = asArray(branchesRes.json?.items).map(asRecord);
      expect(
        branchItems.some((b) => b.kind === "branch" && b.name === "main"),
      ).toBe(true);

      const ghSecret = "ghp_super_secret_e2e_token_999";
      const glSecret = "glpat_super_secret_e2e_888";
      const fsSecret = "feishu_app_secret_e2e_777";

      const addGh = await runCliAsync(
        [
          "sync",
          "add",
          "github",
          "--kb",
          syncKbId,
          "--name",
          "Acme Payments GitHub",
          "--base-url",
          upstreamOrigin,
          "--owner",
          "acme",
          "--repo",
          "payments-docs",
          "--branch",
          "main",
          "--path",
          "docs/",
          "--token",
          ghSecret,
          "--json",
        ],
        cliConfigDir,
        rootTmpDir,
      );
      expect(addGh.exitCode).toBe(0);
      expect(addGh.stdout).not.toContain(ghSecret);
      const ghConn = asRecord(
        (JSON.parse(addGh.stdout) as Record<string, unknown>).connection ??
          JSON.parse(addGh.stdout),
      );
      const ghConnId = String(ghConn.id);
      expect(asRecord(ghConn.configSummary).hasToken).toBe(true);

      const addGl = await runCliAsync(
        [
          "sync",
          "add",
          "gitlab",
          "--kb",
          syncKbId,
          "--name",
          "Risk Engine GitLab",
          "--base-url",
          upstreamOrigin,
          "--project-id",
          "9001",
          "--branch",
          "main",
          "--path",
          "docs/",
          "--token",
          glSecret,
          "--json",
        ],
        cliConfigDir,
        rootTmpDir,
      );
      expect(addGl.exitCode).toBe(0);
      expect(addGl.stdout).not.toContain(glSecret);
      const glConn = asRecord(
        (JSON.parse(addGl.stdout) as Record<string, unknown>).connection ??
          JSON.parse(addGl.stdout),
      );
      const glConnId = String(glConn.id);
      expect(asRecord(glConn.configSummary).hasToken).toBe(true);

      const addFs = await runCliAsync(
        [
          "sync",
          "add",
          "feishu",
          "--kb",
          syncKbId,
          "--name",
          "Ops Handbook Feishu",
          "--base-url",
          upstreamOrigin,
          "--space-id",
          "spc_ops_01",
          "--app-id",
          "cli_mock_app",
          "--app-secret",
          fsSecret,
          "--json",
        ],
        cliConfigDir,
        rootTmpDir,
      );
      expect(addFs.exitCode).toBe(0);
      expect(addFs.stdout).not.toContain(fsSecret);
      const fsConn = asRecord(
        (JSON.parse(addFs.stdout) as Record<string, unknown>).connection ??
          JSON.parse(addFs.stdout),
      );
      const fsConnId = String(fsConn.id);
      expect(asRecord(fsConn.configSummary).hasAppSecret).toBe(true);

      const listRes = await runCliAsync(
        ["sync", "list", "--kb", syncKbId, "--json"],
        cliConfigDir,
        rootTmpDir,
      );
      expect(listRes.exitCode).toBe(0);
      expect(listRes.stdout).not.toContain(ghSecret);
      expect(listRes.stdout).not.toContain(glSecret);
      expect(listRes.stdout).not.toContain(fsSecret);
      const listedConns = asArray(
        (JSON.parse(listRes.stdout) as Record<string, unknown>).connections,
      );
      expect(listedConns).toHaveLength(3);

      for (const connId of [ghConnId, glConnId, fsConnId]) {
        const testRes = await runCliAsync(
          ["sync", "test", connId, "--kb", syncKbId, "--json"],
          cliConfigDir,
          rootTmpDir,
        );
        expect(testRes.exitCode).toBe(0);
        expect((JSON.parse(testRes.stdout) as Record<string, unknown>).ok).toBe(
          true,
        );

        const runRes = await runCliAsync(
          ["sync", "run", connId, "--kb", syncKbId, "--wait", "--json"],
          cliConfigDir,
          rootTmpDir,
        );
        expect(runRes.exitCode).toBe(0);
        const syncRun = asRecord(
          (JSON.parse(runRes.stdout) as Record<string, unknown>).syncRun,
        );
        expect(syncRun.status).toBe("success");
        expect(Number(syncRun.itemsAdded)).toBe(1);
        expect(typeof syncRun.compileJobId).toBe("string");
      }

      const exportSynced = await apiRequest(
        baseUrl,
        `/api/v1/kbs/${syncKbId}/export/okf`,
      );
      expect(exportSynced.status).toBe(200);
      const allExportedText = asArray(exportSynced.json?.files)
        .map((f) => String(asRecord(f).content))
        .join("\n");
      expect(allExportedText).toContain(
        "github://acme/payments-docs@main/docs/settlement.md",
      );
      expect(allExportedText).toContain(
        `gitlab://127.0.0.1:${mockUpstream.port}/9001@main/docs/fraud-rules.md`,
      );
      expect(allExportedText).toContain("feishu://spc_ops_01/nod_kyc_01");

      for (const query of [
        "Clearing Window",
        "Velocity Limits",
        "风控复核流程",
      ]) {
        const searchSynced = await apiRequest(baseUrl, "/api/v1/search", {
          method: "POST",
          body: { kbId: syncKbId, query },
        });
        expect(searchSynced.status).toBe(200);
        expect(asArray(searchSynced.json?.results).length).toBeGreaterThan(0);
      }

      const noopRun = await runCliAsync(
        [
          "sync",
          "run",
          ghConnId,
          "--kb",
          syncKbId,
          "--mode",
          "incremental",
          "--json",
        ],
        cliConfigDir,
        rootTmpDir,
      );
      expect(noopRun.exitCode).toBe(0);
      const noopSyncRun = asRecord(
        (JSON.parse(noopRun.stdout) as Record<string, unknown>).syncRun,
      );
      expect(Number(noopSyncRun.itemsAdded)).toBe(0);
      expect(Number(noopSyncRun.itemsUpdated)).toBe(0);

      const logsRes = await runCliAsync(
        ["sync", "logs", ghConnId, "--kb", syncKbId, "--json"],
        cliConfigDir,
        rootTmpDir,
      );
      expect(logsRes.exitCode).toBe(0);
      const logsJson = JSON.parse(logsRes.stdout) as Record<string, unknown>;
      expect(asArray(logsJson.logs).length).toBeGreaterThanOrEqual(2);

      for (const connId of [ghConnId, glConnId, fsConnId]) {
        const delRes = await runCliAsync(
          ["sync", "delete", connId, "--kb", syncKbId],
          cliConfigDir,
          rootTmpDir,
        );
        expect(delRes.exitCode).toBe(0);
      }

      const chatRes = await fetch(`${baseUrl}/api/v1/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${DEV_API_KEY}`,
        },
        body: JSON.stringify({
          workspaceId: "ws-default",
          kbIds: [syncKbId],
          messages: [
            {
              id: "e2e-u1",
              role: "user",
              parts: [{ type: "text", text: "What is the Clearing Window?" }],
            },
          ],
        }),
      });
      expect(chatRes.status).toBe(200);
      expect(chatRes.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
      const chatStreamText = await chatRes.text();
      expect(chatStreamText).toContain('"type":"start"');
      expect(chatStreamText).toContain('"type":"tool-input-available"');
      expect(chatStreamText).toContain('"type":"tool-output-available"');
      expect(chatStreamText).toContain('"type":"text-delta"');
      expect(chatStreamText).toContain('"type":"data-citations"');
      expect(chatStreamText).toContain('"type":"source-document"');
      expect(chatStreamText).toContain('"type":"data-meta"');
      expect(chatStreamText).toContain('"type":"finish"');
    } finally {
      mockUpstream.stop(true);
    }
  }, 45_000);
});
