import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  GitOkfStorage,
  synchronizeWikiIndexes,
} from "../packages/okf-core/dist/index.js";

const PAGE_COUNT = 300;
const WARM_ITERATIONS = 40;
const DEV_API_KEY = "okf_dev_local_key";
const REPO_ROOT = path.resolve(import.meta.dir, "..");

const CATEGORIES = [
  { dir: "architecture", type: "Architecture", cn: "系统架构" },
  { dir: "services", type: "Service", cn: "核心服务" },
  { dir: "runbooks", type: "Runbook", cn: "运维手册" },
  { dir: "guides", type: "Guide", cn: "开发指南" },
  { dir: "reference", type: "Reference", cn: "接口参考" },
] as const;

const EN_TOPICS = [
  "Distributed Consensus & Replication",
  "Consistent Hashing & Cache Sharding",
  "Hybrid BM25 and Vector Retrieval",
  "Event-Driven Compile Pipeline",
  "Zero-Downtime Schema Migrations",
  "Multi-Tenant RBAC & Audit Governance",
] as const;

const ZH_TOPICS = [
  "分布式缓存一致性哈希与分片容错",
  "高并发检索排序与倒排索引优化",
  "多租户权限控制与审计日志追踪",
  "增量知识图谱构建与版本回滚机制",
  "异步编译流水线与分布式锁调度",
  "文档解析并发扩展与对象存储治理",
] as const;

interface BenchmarkRow {
  label: string;
  coldMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  qps: number;
  speedup: string;
}

interface ManagedServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

async function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate ephemeral port."));
        return;
      }
      const { port } = address;
      server.close((closeErr) => (closeErr ? reject(closeErr) : resolve(port)));
    });
  });
}

async function startServer(dataDir: string): Promise<ManagedServer> {
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = Bun.spawn(["bun", "run", "apps/server/src/index.ts"], {
    cwd: REPO_ROOT,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "all",
      LOG_LEVEL: "error",
      METRICS_LOG_INTERVAL_MS: "0",
      RATE_LIMIT_RPM: "100000",
      AUTH_REQUIRED: "false",
      DEV_API_KEY,
      DOCREADER_URL: "",
      REDIS_URL: "",
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
    },
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const stderrText = await new Response(proc.stderr).text();
      throw new Error(
        `Server exited early (${proc.exitCode}): ${stderrText.slice(0, 600)}`,
      );
    }
    const ok = await fetch(`${baseUrl}/health/ready`)
      .then((res) => res.ok)
      .catch(() => false);
    if (ok) {
      return {
        baseUrl,
        stop: async () => {
          proc.kill("SIGTERM");
          await proc.exited;
        },
      };
    }
    await Bun.sleep(40);
  }
  proc.kill("SIGKILL");
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

function authHeaders(extra: Record<string, string> = {}): HeadersInit {
  return {
    Authorization: `Bearer ${DEV_API_KEY}`,
    ...extra,
  };
}

async function callMcpTool(
  baseUrl: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: authHeaders({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    }),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  assert.equal(res.status, 200, `MCP ${name} failed with HTTP ${res.status}`);
  const raw = await res.text();
  const payload = raw.trim().startsWith("{")
    ? JSON.parse(raw)
    : JSON.parse(
        raw
          .split(/\r?\n/u)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .filter(Boolean)
          .pop() ?? "{}",
      );
  assert.equal(payload.error, undefined, `MCP ${name} RPC error`);
  const textContent = payload.result?.content?.[0]?.text;
  assert.equal(typeof textContent, "string", `MCP ${name} missing text result`);
  return JSON.parse(textContent) as Record<string, unknown>;
}

function buildPageMarkdown(index: number): { path: string; content: string } {
  const category = CATEGORIES[index % CATEGORIES.length];
  const enTopic = EN_TOPICS[index % EN_TOPICS.length];
  const zhTopic = ZH_TOPICS[index % ZH_TOPICS.length];
  const id = String(index + 1).padStart(3, "0");
  const nextIdx = (index + 1) % PAGE_COUNT;
  const nextCategory = CATEGORIES[nextIdx % CATEGORIES.length];
  const nextId = String(nextIdx + 1).padStart(3, "0");
  const prevIdx = (index + PAGE_COUNT - 1) % PAGE_COUNT;
  const prevCategory = CATEGORIES[prevIdx % CATEGORIES.length];
  const prevId = String(prevIdx + 1).padStart(3, "0");
  const filePath = `${category.dir}/concept-${id}.md`;

  const content = [
    "---",
    `type: ${category.type}`,
    `title: "${enTopic} #${id}"`,
    `description: "${enTopic} (${zhTopic}) module ${id} architecture and operational reference."`,
    "status: stable",
    "tags:",
    `  - ${category.dir}`,
    `  - module-${index % 12}`,
    "  - performance",
    "sources:",
    `  - id: okf-source-bench-${id}`,
    `    resource: repo://src/${category.dir}/module-${id}.ts`,
    "verified:",
    `  - by: okf-kb/0.1.0`,
    `    at: "2026-12-27T00:00:00Z"`,
    "---",
    "",
    `# ${enTopic} #${id}`,
    "",
    `Overview of ${enTopic} (${category.cn} · ${zhTopic}) for node ${id}.`,
    "",
    "## Overview",
    "",
    `Component ${id} implements ${enTopic.toLowerCase()} with deterministic quorum checkpoints, distributed consensus replication architecture, and low-latency state snapshots.`,
    `核心模块 ${id} 负责${zhTopic}，在多节点部署下保持强一致与毫秒级读取响应。`,
    "",
    "## Architecture",
    "",
    `Integrates directly with [Concept ${nextId}](../${nextCategory.dir}/concept-${nextId}.md) and depends on [Concept ${prevId}](../${prevCategory.dir}/concept-${prevId}.md).`,
    "Uses versioned cache keys bound to Git HEAD SHA so warm reads bypass repeated disk I/O and AST parsing while invalidating automatically on commit.",
    "",
    "## Performance Characteristics",
    "",
    `Benchmark profile ${id}: WAL + mmap SQLite indexing, Chinese trigram FTS5 matching for 分布式缓存一致性哈希 queries, and incremental SHA-256 section hashing.`,
    "",
    "## Operational Checklist",
    "",
    `Monitor p50/p95 latency budgets for module ${id}, verify ETag 304 hit ratio, and track Grounded Claims freshness across repo://src/${category.dir}/module-${id}.ts.`,
    "",
  ].join("\n");

  return { path: filePath, content };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

async function measureWarm(
  iterations: number,
  fn: () => Promise<void>,
): Promise<{ p50Ms: number; p95Ms: number; p99Ms: number; qps: number }> {
  const samples: number[] = [];
  const batchStart = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  const totalSec = (performance.now() - batchStart) / 1000;
  samples.sort((a, b) => a - b);
  return {
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    p99Ms: percentile(samples, 99),
    qps: totalSec > 0 ? iterations / totalSec : 0,
  };
}

function formatTable(rows: readonly BenchmarkRow[]): string {
  const headers = [
    "Operation",
    "Cold (ms)",
    "Warm p50",
    "Warm p95",
    "Warm p99",
    "Warm QPS",
    "Speedup",
  ];
  const matrix = rows.map((row) => [
    row.label,
    row.coldMs.toFixed(2),
    `${row.p50Ms.toFixed(2)}ms`,
    `${row.p95Ms.toFixed(2)}ms`,
    `${row.p99Ms.toFixed(2)}ms`,
    row.qps.toFixed(0),
    row.speedup,
  ]);
  const widths = headers.map((header, col) =>
    Math.max(header.length, ...matrix.map((line) => line[col].length)),
  );
  const sep = `+${widths.map((w) => "-".repeat(w + 2)).join("+")}+`;
  const renderLine = (cells: readonly string[]) =>
    `| ${cells
      .map((cell, col) =>
        col === 0 ? cell.padEnd(widths[col]) : cell.padStart(widths[col]),
      )
      .join(" | ")} |`;

  return [sep, renderLine(headers), sep, ...matrix.map(renderLine), sep].join(
    "\n",
  );
}

async function main(): Promise<void> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "okf-kb-bench-"));
  let activeServer: ManagedServer | undefined;

  try {
    const seedStart = performance.now();
    activeServer = await startServer(dataDir);

    const kbRes = await fetch(
      `${activeServer.baseUrl}/api/v1/workspaces/ws-default/kbs`,
      {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          name: "Benchmark 300-Page KB",
          mode: "hybrid",
          language: "en",
        }),
      },
    );
    assert.equal(kbRes.status, 201, "Failed to create benchmark KB");
    const kbBody = (await kbRes.json()) as { kb: { id: string } };
    const kbId = kbBody.kb.id;

    const kbStorage = new GitOkfStorage({
      rootDir: path.join(dataDir, "kbs", kbId),
    });
    await kbStorage.runBatch(
      `Seed ${PAGE_COUNT} OKF v0.3 pages`,
      async (fs) => {
        for (let i = 0; i < PAGE_COUNT; i += 1) {
          const page = buildPageMarkdown(i);
          await fs.write(page.path, page.content);
        }
        await synchronizeWikiIndexes(fs);
      },
    );

    const begun = await callMcpTool(activeServer.baseUrl, "kb_begin", {
      kbId,
      mode: "full",
    });
    const sessionId = String(begun.sessionId);
    const finished = await callMcpTool(activeServer.baseUrl, "kb_finish", {
      sessionId,
      summary: "Benchmark index build",
    });
    const indexedSections = Number(finished.indexedSections ?? 0);
    assert.ok(
      indexedSections >= PAGE_COUNT * 4,
      `Expected >= ${PAGE_COUNT * 4} indexed sections, got ${indexedSections}`,
    );

    await activeServer.stop();
    activeServer = await startServer(dataDir);
    const seedMs = performance.now() - seedStart;

    const baseUrl = activeServer.baseUrl;
    const rows: BenchmarkRow[] = [];

    let pagesEtag = "";
    const pagesUrl = `${baseUrl}/api/v1/kbs/${kbId}/pages?page=1&pageSize=100`;
    const pagesColdStart = performance.now();
    {
      const res = await fetch(pagesUrl, { headers: authHeaders() });
      assert.equal(res.status, 200);
      pagesEtag = res.headers.get("etag") ?? "";
      assert.ok(pagesEtag.length > 0, "Expected ETag header on /pages");
      const data = (await res.json()) as {
        pages: unknown[];
        pagination?: { total: number };
      };
      assert.equal(data.pages.length, 100);
      assert.equal(data.pagination?.total, PAGE_COUNT);
    }
    const pagesColdMs = performance.now() - pagesColdStart;

    const pagesWarm = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(pagesUrl, { headers: authHeaders() });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { pages: unknown[] };
      assert.equal(data.pages.length, 100);
    });
    rows.push({
      label: "GET /pages (300 pages, cached)",
      coldMs: pagesColdMs,
      ...pagesWarm,
      speedup: `${(pagesColdMs / Math.max(pagesWarm.p50Ms, 0.01)).toFixed(1)}x`,
    });

    const pages304 = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(pagesUrl, {
        headers: authHeaders({ "If-None-Match": pagesEtag }),
      });
      assert.equal(res.status, 304);
      await res.arrayBuffer();
    });
    rows.push({
      label: "GET /pages (ETag 304)",
      coldMs: pagesColdMs,
      ...pages304,
      speedup: `${(pagesColdMs / Math.max(pages304.p50Ms, 0.01)).toFixed(1)}x`,
    });

    let graphEtag = "";
    const graphUrl = `${baseUrl}/api/v1/kbs/${kbId}/graph`;
    const graphColdStart = performance.now();
    {
      const res = await fetch(graphUrl, { headers: authHeaders() });
      assert.equal(res.status, 200);
      graphEtag = res.headers.get("etag") ?? "";
      assert.ok(graphEtag.length > 0, "Expected ETag header on /graph");
      const data = (await res.json()) as {
        nodes: unknown[];
        edges: unknown[];
      };
      assert.ok(data.nodes.length >= PAGE_COUNT);
      assert.ok(data.edges.length >= PAGE_COUNT);
    }
    const graphColdMs = performance.now() - graphColdStart;

    const graphWarm = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(graphUrl, { headers: authHeaders() });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { nodes: unknown[] };
      assert.ok(data.nodes.length >= PAGE_COUNT);
    });
    rows.push({
      label: "GET /graph (300 nodes, cached)",
      coldMs: graphColdMs,
      ...graphWarm,
      speedup: `${(graphColdMs / Math.max(graphWarm.p50Ms, 0.01)).toFixed(1)}x`,
    });

    const graph304 = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(graphUrl, {
        headers: authHeaders({ "If-None-Match": graphEtag }),
      });
      assert.equal(res.status, 304);
      await res.arrayBuffer();
    });
    rows.push({
      label: "GET /graph (ETag 304)",
      coldMs: graphColdMs,
      ...graph304,
      speedup: `${(graphColdMs / Math.max(graph304.p50Ms, 0.01)).toFixed(1)}x`,
    });

    const enSearchBody = JSON.stringify({
      kbId,
      query: "distributed consensus replication architecture",
      limit: 10,
      mode: "hybrid",
    });
    const enColdStart = performance.now();
    {
      const res = await fetch(`${baseUrl}/api/v1/search`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: enSearchBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { results: unknown[] };
      assert.ok(data.results.length > 0, "Expected English search hits");
    }
    const enColdMs = performance.now() - enColdStart;

    const enWarm = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(`${baseUrl}/api/v1/search`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: enSearchBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { results: unknown[] };
      assert.ok(data.results.length > 0);
    });
    rows.push({
      label: "POST /search (EN FTS5 -> cache)",
      coldMs: enColdMs,
      ...enWarm,
      speedup: `${(enColdMs / Math.max(enWarm.p50Ms, 0.01)).toFixed(1)}x`,
    });

    const zhSearchBody = JSON.stringify({
      kbId,
      query: "分布式缓存一致性哈希",
      limit: 10,
      mode: "hybrid",
    });
    const zhColdStart = performance.now();
    {
      const res = await fetch(`${baseUrl}/api/v1/search`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: zhSearchBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { results: unknown[] };
      assert.ok(data.results.length > 0, "Expected Chinese search hits");
    }
    const zhColdMs = performance.now() - zhColdStart;

    const zhWarm = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(`${baseUrl}/api/v1/search`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: zhSearchBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { results: unknown[] };
      assert.ok(data.results.length > 0);
    });
    rows.push({
      label: "POST /search (ZH Trigram -> cache)",
      coldMs: zhColdMs,
      ...zhWarm,
      speedup: `${(zhColdMs / Math.max(zhWarm.p50Ms, 0.01)).toFixed(1)}x`,
    });

    const readBody = JSON.stringify({
      kbId,
      page: "architecture/concept-001.md",
      sections: ["overview", "performance-characteristics"],
      includeProvenance: true,
    });
    const readColdStart = performance.now();
    {
      const res = await fetch(`${baseUrl}/api/v1/read`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: readBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        sections: unknown[];
        provenance?: { sources: unknown[] };
      };
      assert.equal(data.sections.length, 2);
      assert.ok((data.provenance?.sources.length ?? 0) > 0);
    }
    const readColdMs = performance.now() - readColdStart;

    const readWarm = await measureWarm(WARM_ITERATIONS, async () => {
      const res = await fetch(`${baseUrl}/api/v1/read`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: readBody,
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { sections: unknown[] };
      assert.equal(data.sections.length, 2);
    });
    rows.push({
      label: "POST /read (H2 + provenance)",
      coldMs: readColdMs,
      ...readWarm,
      speedup: `${(readColdMs / Math.max(readWarm.p50Ms, 0.01)).toFixed(1)}x`,
    });

    console.log(
      `\nOKF-KB Platform Benchmark (${PAGE_COUNT} OKF v0.3 pages, ${indexedSections} H2 sections, ${WARM_ITERATIONS} warm iters/op; setup ${seedMs.toFixed(0)}ms)\n`,
    );
    console.log(formatTable(rows));
    console.log("");
  } finally {
    if (activeServer) {
      await activeServer.stop().catch(() => undefined);
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}

await main();
