import { createTestDatabase } from "./test-postgres.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  GitOkfStorage,
  synchronizeWikiIndexes,
} from "../packages/okf-core/dist/index.js";

type Rec = Record<string, unknown>;
type Row = [string, number, number, number, number, number, string];
const N = 300;
const ITERS = 40;
const KEY = "okf_dev_local_key";
const ROOT = path.resolve(import.meta.dir, "..");
const CATS =
  "architecture:Architecture:系统架构|services:Service:核心服务|runbooks:Runbook:运维手册|guides:Guide:开发指南|reference:Reference:接口参考"
    .split("|")
    .map((s) => s.split(":") as [string, string, string]);
const EN =
  "Distributed Consensus & Replication|Consistent Hashing & Cache Sharding|Hybrid BM25 and Vector Retrieval|Event-Driven Compile Pipeline|Zero-Downtime Schema Migrations|Multi-Tenant RBAC & Audit Governance".split(
    "|",
  );
const ZH =
  "分布式缓存一致性哈希与分片容错|高并发检索排序与倒排索引优化|多租户权限控制与审计日志追踪|增量知识图谱构建与版本回滚机制|异步编译流水线与分布式锁调度|文档解析并发扩展与对象存储治理".split(
    "|",
  );
const BASE_ENV = Object.fromEntries(
  "SERVER_ROLE=all LOG_LEVEL=error METRICS_LOG_INTERVAL_MS=0 RATE_LIMIT_RPM=100000 AUTH_REQUIRED=false DOCREADER_URL= REDIS_URL= OPENAI_API_KEY= ANTHROPIC_API_KEY="
    .split(" ")
    .map((kv) => kv.split("=")),
);

const hdrs = (ex?: Record<string, string>) => ({
  Authorization: `Bearer ${KEY}`,
  ...ex,
});
const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const pct = (s: number[], p: number) =>
  s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ??
  0;

async function startServer(dataDir: string) {
  const s = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = s.port;
  s.stop(true);
  if (typeof port !== "number") throw new Error("Failed to allocate port.");
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    ...BASE_ENV,
    PORT: String(port),
    DATA_DIR: dataDir,
    DATABASE_URL: database.url,
    DEV_API_KEY: KEY,
  };
  const proc = Bun.spawn(["bun", "run", "apps/server/src/index.ts"], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "pipe",
    env,
  });
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    if (proc.exitCode !== null)
      throw new Error(
        `Server exited (${proc.exitCode}): ${(await new Response(proc.stderr).text()).slice(0, 600)}`,
      );
    if (
      await fetch(`${baseUrl}/health/ready`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return { baseUrl, stop: () => (proc.kill("SIGTERM"), proc.exited) };
    await Bun.sleep(40);
  }
  proc.kill("SIGKILL");
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

async function callMcp(base: string, name: string, args: Rec): Promise<Rec> {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: hdrs({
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
  assert.equal(res.status, 200, `MCP ${name} HTTP ${res.status}`);
  const raw = await res.text();
  const data = raw
    .split(/\r?\n/u)
    .findLast((l) => l.startsWith("data:"))
    ?.slice(5)
    .trim();
  const rpc = JSON.parse(raw.trim().startsWith("{") ? raw : (data ?? "{}")) as {
    error?: unknown;
    result?: { content?: Array<{ text?: unknown }> };
  };
  assert.equal(rpc.error, undefined, `MCP ${name} RPC error`);
  const txt = rpc.result?.content?.[0]?.text;
  assert.equal(typeof txt, "string", `MCP ${name} missing text`);
  return JSON.parse(txt) as Rec;
}

function buildPage(i: number) {
  const [dir, type, cn] = CATS[i % CATS.length]!;
  const en = EN[i % EN.length]!;
  const zh = ZH[i % ZH.length]!;
  const pad = (x: number) => String(x + 1).padStart(3, "0");
  const id = pad(i);
  const nIdx = (i + 1) % N;
  const pIdx = (i + N - 1) % N;
  const nRef = `../${CATS[nIdx % CATS.length]![0]}/concept-${pad(nIdx)}.md`;
  const pRef = `../${CATS[pIdx % CATS.length]![0]}/concept-${pad(pIdx)}.md`;
  return {
    path: `${dir}/concept-${id}.md`,
    content: `---\ntype: ${type}\ntitle: "${en} #${id}"\ndescription: "${en} (${zh}) module ${id} architecture and operational reference."\nstatus: stable\ntags:\n  - ${dir}\n  - module-${i % 12}\n  - performance\nsources:\n  - id: okf-source-bench-${id}\n    resource: repo://src/${dir}/module-${id}.ts\nverified:\n  - by: okf-kb/0.1.0\n    at: "2026-12-27T00:00:00Z"\n---\n\n# ${en} #${id}\n\nOverview of ${en} (${cn} · ${zh}) for node ${id}.\n\n## Overview\n\nComponent ${id} implements ${en.toLowerCase()} with deterministic quorum checkpoints, distributed consensus replication architecture, and low-latency state snapshots.\n核心模块 ${id} 负责${zh}，在多节点部署下保持强一致与毫秒级读取响应。\n\n## Architecture\n\nIntegrates directly with [Concept ${pad(nIdx)}](${nRef}) and depends on [Concept ${pad(pIdx)}](${pRef}).\nUses versioned cache keys bound to Git HEAD SHA so warm reads bypass repeated disk I/O and AST parsing while invalidating automatically on commit.\n\n## Performance Characteristics\n\nBenchmark profile ${id}: PostgreSQL full-text indexing, Chinese substring matching for 分布式缓存一致性哈希 queries, and incremental SHA-256 section hashing.\n\n## Operational Checklist\n\nMonitor p50/p95 latency budgets for module ${id}, verify ETag 304 hit ratio, and track Grounded Claims freshness across repo://src/${dir}/module-${id}.ts.\n`,
  };
}

async function warm(label: string, coldMs: number, fn: () => Promise<void>) {
  const s: number[] = [];
  const tStart = performance.now();
  for (let i = 0; i < ITERS; i += 1) {
    const t0 = performance.now();
    await fn();
    s.push(performance.now() - t0);
  }
  const sec = (performance.now() - tStart) / 1000;
  s.sort((a, b) => a - b);
  const p50 = pct(s, 50);
  const row: Row = [
    label,
    coldMs,
    p50,
    pct(s, 95),
    pct(s, 99),
    sec > 0 ? ITERS / sec : 0,
    `${(coldMs / Math.max(p50, 0.01)).toFixed(1)}x`,
  ];
  return row;
}

function table(rows: Row[]): string {
  const h =
    "Operation|Cold (ms)|Warm p50|Warm p95|Warm p99|Warm QPS|Speedup".split(
      "|",
    );
  const ms = (v: number) => `${v.toFixed(2)}ms`;
  const m = rows.map(([l, c, a, b, d, q, sp]) => [
    l,
    c.toFixed(2),
    ms(a),
    ms(b),
    ms(d),
    q.toFixed(0),
    sp,
  ]);
  const w = h.map((c, i) => Math.max(c.length, ...m.map((r) => r[i]!.length)));
  const sep = `+${w.map((x) => "-".repeat(x + 2)).join("+")}+`;
  const ln = (cs: string[]) =>
    `| ${cs.map((c, i) => (i ? c.padStart(w[i]!) : c.padEnd(w[i]!))).join(" | ")} |`;
  return [sep, ln(h), sep, ...m.map(ln), sep].join("\n");
}

const database = await createTestDatabase();
const dataDir = await mkdtemp(path.join(os.tmpdir(), "okf-kb-bench-"));
let srv: Awaited<ReturnType<typeof startServer>> | undefined;
try {
  const seedT0 = performance.now();
  srv = await startServer(dataDir);
  const req = async (url: string, body?: Rec, status = 200) => {
    const raw = body ? JSON.stringify(body) : undefined;
    const h = hdrs(raw ? { "Content-Type": "application/json" } : undefined);
    const r = await fetch(
      url,
      raw ? { method: "POST", headers: h, body: raw } : { headers: h },
    );
    assert.equal(r.status, status);
    return { etag: r.headers.get("etag") ?? "", data: (await r.json()) as Rec };
  };
  const { data: kbData } = await req(
    `${srv.baseUrl}/api/v1/workspaces/ws-default/kbs`,
    { name: "Benchmark 300-Page KB", mode: "hybrid", language: "en" },
    201,
  );
  const kbId = (kbData.kb as { id: string }).id;

  await new GitOkfStorage({
    rootDir: path.join(dataDir, "kbs", kbId),
  }).runBatch(`Seed ${N} OKF v0.3 pages`, async (fs) => {
    for (let i = 0; i < N; i += 1) {
      const p = buildPage(i);
      await fs.write(p.path, p.content);
    }
    await synchronizeWikiIndexes(fs);
  });
  const begun = await callMcp(srv.baseUrl, "kb_begin", { kbId, mode: "full" });
  const fin = await callMcp(srv.baseUrl, "kb_finish", {
    sessionId: String(begun.sessionId),
    summary: "Benchmark index build",
  });
  const indexed = Number(fin.indexedSections ?? 0);
  assert.ok(
    indexed >= N * 4,
    `Expected >= ${N * 4} indexed sections, got ${indexed}`,
  );

  await srv.stop();
  srv = await startServer(dataDir);
  const seedMs = performance.now() - seedT0;
  const base = srv.baseUrl;
  const rows: Row[] = [];

  const run = async (
    label: string,
    p: string,
    ok: (d: Rec, c: boolean) => void,
    body?: Rec,
    eLabel?: string,
  ) => {
    const url = `${base}${p}`;
    const t0 = performance.now();
    const { etag, data } = await req(url, body);
    ok(data, true);
    const coldMs = performance.now() - t0;
    const add = async (l: string, fn: () => Promise<void>) =>
      rows.push(await warm(l, coldMs, fn));
    await add(label, async () => ok((await req(url, body)).data, false));
    if (!eLabel) return;
    assert.ok(etag.length > 0);
    const h = hdrs({ "If-None-Match": etag });
    await add(eLabel, async () => {
      const r = await fetch(url, { headers: h });
      assert.equal(r.status, 304);
      await r.arrayBuffer();
    });
  };

  const chkPages = (d: Rec, c: boolean) =>
    assert.ok(
      len(d.pages) === 100 && (!c || (d.pagination as Rec)?.total === N),
    );
  const chkGraph = (d: Rec, c: boolean) =>
    assert.ok(len(d.nodes) >= N && (!c || len(d.edges) >= N));
  const chkRead = (d: Rec, c: boolean) =>
    assert.ok(
      len(d.sections) === 2 && (!c || len((d.provenance as Rec)?.sources) > 0),
    );
  const srch = (l: string, query: string) =>
    run(l, "/api/v1/search", (d) => assert.ok(len(d.results) > 0), {
      kbId,
      query,
      limit: 10,
      mode: "hybrid",
    });

  await run(
    "GET /pages (300 pages, cached)",
    `/api/v1/kbs/${kbId}/pages?page=1&pageSize=100`,
    chkPages,
    undefined,
    "GET /pages (ETag 304)",
  );
  await run(
    "GET /graph (300 nodes, cached)",
    `/api/v1/kbs/${kbId}/graph`,
    chkGraph,
    undefined,
    "GET /graph (ETag 304)",
  );
  await srch(
    "POST /search (EN PostgreSQL -> cache)",
    "distributed consensus replication architecture",
  );
  await srch("POST /search (ZH PostgreSQL -> cache)", "分布式缓存一致性哈希");
  await run("POST /read (H2 + provenance)", "/api/v1/read", chkRead, {
    kbId,
    page: "architecture/concept-001.md",
    sections: ["overview", "performance-characteristics"],
    includeProvenance: true,
  });

  console.log(
    `\nOKF-KB Platform Benchmark (${N} OKF v0.3 pages, ${indexed} H2 sections, ${ITERS} warm iters/op; setup ${seedMs.toFixed(0)}ms)\n${table(rows)}\n`,
  );
} finally {
  if (srv) await srv.stop().catch(() => undefined);
  await database.drop();
  await rm(dataDir, { recursive: true, force: true });
}
