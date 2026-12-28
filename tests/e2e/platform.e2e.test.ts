import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import {
  FsOkfStorage,
  listWikiConceptPaths,
  validateOkfFrontmatter,
} from "../../packages/okf-core/dist/index.js";
import {
  type ApiClient,
  asArray,
  asRecord,
  cleanEnv,
  CLI_BIN,
  createClient,
  type Rec,
  recs,
  REPO_ROOT,
  reservePort,
  runCliAsync,
  runCliSync,
  SERVER_DIR,
  stopProcess,
  TestHarness,
  waitForHttp,
} from "./helpers.js";

const DEV_KEY = "okf_dev_e2e_key";
const WS = "/api/v1/workspaces/ws-default";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const MIGRATIONS =
  "0001_initial 0002_audit_logs 0003_audit_trace_id 0004_performance_indexes 0005_external_sync 0006_pure_okf_sections 0007_users_auth_rbac 0008_chat_and_qa_profile 0009_kb_proposals 0010_hybrid_embeddings 0011_faq_usage 0012_drop_embeddings".split(
    " ",
  );
const MCP_TOOLS =
  "kb_ask kb_begin kb_check_diff kb_check_duplicate kb_compile_status kb_context kb_fact_sweep kb_finish kb_ingest_source kb_inspect_page_claims kb_list_faqs kb_list_kbs kb_list_proposals kb_list_workspaces kb_migrate_v03 kb_next_page kb_propose_page kb_pull_patterns kb_read kb_read_batch kb_search kb_share_pattern kb_submit_page kb_submit_plan kb_verify_page".split(
    " ",
  );

function startMockUpstream() {
  const b64 = Buffer.from(
    "# Cross-Border Settlement\n\n## Clearing Window\n\nCross-border clearing batches settle every T+1 business day with idempotent ledger entries.\n",
    "utf8",
  ).toString("base64");
  const jsonRoutes = JSON.parse(
    `{"/repos/acme/payments-docs":{"id":42,"name":"payments-docs","full_name":"acme/payments-docs","default_branch":"main","html_url":"https://github.com/acme/payments-docs"},"/repos/acme/payments-docs/commits/main":{"sha":"abc123def456"},"/repos/acme/payments-docs/branches":[{"name":"main"},{"name":"release/v1"}],"/repos/acme/payments-docs/git/trees/abc123def456":{"sha":"abc123def456","truncated":false,"tree":[{"path":"docs/settlement.md","type":"blob","sha":"blob-settlement-1","size":240}]},"/api/v4/projects/9001":{"id":9001,"name":"risk-engine","path_with_namespace":"core/risk-engine","default_branch":"main","web_url":"https://gitlab.internal/core/risk-engine"},"/api/v4/projects/9001/repository/branches/main":{"name":"main","commit":{"id":"glcommit789"}},"/api/v4/projects/9001/repository/tree":[{"id":"glblob1","name":"fraud-rules.md","type":"blob","path":"docs/fraud-rules.md"}],"/open-apis/auth/v3/tenant_access_token/internal":{"code":0,"tenant_access_token":"t-mock-feishu-token","expire":7200},"/open-apis/wiki/v2/spaces":{"code":0,"data":{"items":[{"space_id":"spc_ops_01","name":"Ops Handbook","description":"Internal operations handbook"}],"has_more":false}},"/open-apis/wiki/v2/spaces/spc_ops_01/nodes":{"code":0,"data":{"items":[{"space_id":"spc_ops_01","node_token":"nod_kyc_01","obj_token":"doc_kyc_01","obj_type":"docx","has_child":false,"title":"商户入网审核规范","obj_edit_time":"1735200000"}],"has_more":false}},"/open-apis/docx/v1/documents/doc_kyc_01/blocks":{"code":0,"data":{"items":[{"block_id":"b1","block_type":1,"children":["b2","b3"],"page":{"elements":[{"text_run":{"content":"商户入网审核规范"}}]}},{"block_id":"b2","parent_id":"b1","block_type":4,"heading2":{"elements":[{"text_run":{"content":"风控复核流程"}}]}},{"block_id":"b3","parent_id":"b1","block_type":2,"text":{"elements":[{"text_run":{"content":"所有跨境商户在开通结算通道前必须完成合规风控复核与材料归档。"}}]}}],"has_more":false}}}`,
  ) as Rec;
  jsonRoutes["/repos/acme/payments-docs/contents/docs/settlement.md"] = {
    path: "docs/settlement.md",
    sha: "blob-settlement-1",
    encoding: "base64",
    content: b64,
  };
  return Bun.serve({
    port: 0,
    fetch(req) {
      const p = new URL(req.url).pathname;
      if (
        decodeURIComponent(p) ===
        "/api/v4/projects/9001/repository/files/docs/fraud-rules.md/raw"
      ) {
        return new Response(
          "# Risk Engine Rules\n\n## Velocity Limits\n\nGitLab velocity guardrails reject burst transactions exceeding merchant thresholds.\n",
          { status: 200, headers: { "Content-Type": "text/plain" } },
        );
      }
      return p in jsonRoutes
        ? Response.json(jsonRoutes[p])
        : new Response("Not Found", { status: 404 });
    },
  });
}

describe("OKF-KB platform system E2E", () => {
  const harness = new TestHarness();
  let rootTmpDir = "",
    dataDir = "",
    cliConfigDir = "",
    logFilePath = "",
    baseUrl = "";
  let api!: ApiClient;
  let kbId = "",
    topHitPage = "",
    topHitSection = "";

  const cli = (args: string[]) => runCliSync(args, cliConfigDir, rootTmpDir);
  const cliAsync = (args: string[]) =>
    runCliAsync(
      args,
      rootTmpDir,
      cleanEnv({ OKFKB_CONFIG_DIR: cliConfigDir, NO_COLOR: "1" }),
    );
  const cliJson = (args: string[]) => {
    const r = cli(args);
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout) as Rec;
  };
  const cliAsyncJson = async (args: string[]) => {
    const r = await cliAsync(args);
    expect(r.exitCode).toBe(0);
    return { raw: r.stdout, json: JSON.parse(r.stdout) as Rec };
  };

  beforeAll(async () => {
    rootTmpDir = harness.tmpDir("okfkb-e2e-main-");
    dataDir = path.join(rootTmpDir, "data");
    cliConfigDir = path.join(rootTmpDir, "cli-config");
    logFilePath = path.join(rootTmpDir, "server.ndjson");

    const migrateEnv = cleanEnv({
      DATA_DIR: dataDir,
      STORAGE_MODE: "sqlite",
      LOG_LEVEL: "info",
    });
    const runMig = () => {
      const r = Bun.spawnSync(["bun", "run", "db:migrate"], {
        cwd: REPO_ROOT,
        env: migrateEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(r.exitCode).toBe(0);
      return new TextDecoder()
        .decode(r.stdout)
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Rec)
        .find((e) => e.msg === "database_migrations_complete");
    };
    const m1 = runMig(),
      m2 = runMig();
    expect(asArray(m1?.applied)).toEqual(MIGRATIONS);
    expect(asArray(m1?.skipped)).toHaveLength(0);
    expect(asArray(m2?.applied)).toHaveLength(0);
    expect(asArray(m2?.skipped)).toEqual(MIGRATIONS);

    const port = reservePort();
    baseUrl = `http://127.0.0.1:${port}`;
    api = createClient(baseUrl, { token: DEV_KEY });
    harness.spawnServer(dataDir, "all", DEV_KEY, port, {
      LOG_LEVEL: "info",
      LOG_FILE: logFilePath,
      MAX_JSON_BODY_BYTES: "65536",
    });
    await waitForHttp(`${baseUrl}/health/ready`);
  }, 30_000);

  afterAll(() => harness.cleanup());

  test("health probes, OpenAPI 3.1, docs, security headers, X-Request-Id, and error envelope", async () => {
    const pub = createClient(baseUrl);
    const h = await pub.go("GET", "/health", 200, undefined, {
      headers: { "X-Request-Id": "e2e-trace-req-001" },
    });
    expect(h.headers.get("x-request-id")).toBe("e2e-trace-req-001");
    expect(h.headers.get("x-content-type-options")).toBe("nosniff");
    expect(h.headers.get("x-frame-options")).toBe("DENY");
    expect(h.headers.get("referrer-policy")).toBe("no-referrer");
    expect(h.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(h.json?.status).toBe("ok");
    expect(h.json?.runtime).toBe("bun");

    const live = await pub.get("/health/live");
    expect(live.status).toBe("ok");
    expect(typeof live.uptimeSeconds).toBe("number");

    const ready = await pub.get("/health/ready");
    const c = asRecord(ready.checks);
    expect(ready.runtime).toBe("bun");
    expect(ready.role).toBe("all");
    expect(asRecord(c.database).ok).toBe(true);
    expect(typeof asRecord(c.database).latencyMs).toBe("number");
    expect(asRecord(c.objectStore).ok).toBe(true);
    expect(asRecord(c.objectStore).backend).toBe("local");

    const oapi = await pub.get("/openapi.json");
    expect(oapi.openapi).toBe("3.1.0");
    const paths = asRecord(oapi.paths);
    for (const p of "/health/ready /api/v1/search /api/v1/workspaces/{wsId}/audit-logs /api/v1/workspaces/{wsId}/overview /api/v1/workspaces/{wsId}/members/{memberId} /mcp".split(
      " ",
    ))
      expect(paths[p]).toBeDefined();

    const docs = await pub.go("GET", "/docs", 200);
    expect(docs.headers.get("content-type")).toContain("text/html");
    expect(docs.text).toContain("/openapi.json");

    const miss = await api.go("GET", "/api/v1/does-not-exist", 404, undefined, {
      headers: { "X-Request-Id": "e2e-404-trace" },
    });
    expect(miss.headers.get("x-request-id")).toBe("e2e-404-trace");
    const err = asRecord(miss.json?.error);
    expect(err.code).toBe("not_found");
    expect(err.requestId).toBe("e2e-404-trace");
    expect(typeof err.message).toBe("string");
  });

  test("workspace API key RBAC enforcement and enterprise audit logs", async () => {
    const ck = await api.post(
      `${WS}/api-keys`,
      { name: "E2E Viewer Key", role: "viewer" },
      201,
      { headers: { "X-Request-Id": "e2e-create-viewer-key" } },
    );
    const keyId = String(asRecord(ck.apiKey).id),
      secret = String(ck.secretKey);
    expect(secret.length).toBeGreaterThan(10);
    const viewer = createClient(baseUrl, { token: secret });

    await viewer.go("GET", "/api/v1/workspaces", 200);
    const vw = await viewer.post(
      `${WS}/kbs`,
      { name: "Forbidden KB", mode: "hybrid" },
      403,
      { headers: { "X-Request-Id": "e2e-rbac-403" } },
    );
    expect(asRecord(vw.error).requestId).toBe("e2e-rbac-403");
    await viewer.go("GET", `${WS}/audit-logs`, 403);

    const logs = recs((await api.get(`${WS}/audit-logs?limit=20`)).logs);
    expect(
      logs.find((e) => e.action === "api_key.create" && e.resourceId === keyId)
        ?.requestId,
    ).toBe("e2e-create-viewer-key");
    await api.del(`${WS}/api-keys/${keyId}`);
    await viewer.go("GET", "/api/v1/workspaces", 401);
  });

  test("compiled okfkb CLI flow: login, doctor, kb create, push --compile, EN/ZH search, read, ask SSE, audit, pull OKF v0.3, mcp serve", async () => {
    const docsDir = path.join(rootTmpDir, "docs-input"),
      pullDir = path.join(rootTmpDir, "okf-export");
    await Bun.write(
      path.join(docsDir, "auth-and-retrieval.md"),
      "# Authentication and Retrieval Architecture\n\n## Token Verification Flow\n\nRequests authenticate with workspace-scoped HMAC-SHA256 API keys via Bearer or X-API-Key headers.\nRBAC enforces viewer, editor, admin, and owner permissions on all endpoints.\n\n## Distributed Cache and OKF Section Search\n\n系统采用分布式缓存架构与纯 OKF 章节检索，结合 BM25 倒排权重与中文三元组精准定位章节。\n",
    );
    await Bun.write(
      path.join(docsDir, "operations-runbook.md"),
      "# Operations Runbook\n\n## Split API and Worker Topology\n\nAPI pods serve HTTP and Remote MCP while worker pods claim pending compile jobs from SQLite or PostgreSQL.\n\n## 中文治理与审计\n\n所有知识库变更都会写入企业级审计日志并保留完整的 Git 版本历史。\n",
    );

    expect(
      cli([
        "login",
        "--server",
        baseUrl,
        "--api-key",
        DEV_KEY,
        "--workspace",
        "ws-default",
      ]).exitCode,
    ).toBe(0);
    const docJ = cliJson(["doctor", "--json"]);
    expect(docJ.ok).toBe(true);
    expect(recs(docJ.checks).find((c) => c.name === "database")?.status).toBe(
      "pass",
    );
    expect(recs(docJ.checks).find((c) => c.name === "mcp")?.status).toBe(
      "pass",
    );

    const cKb = cli([
      "kb",
      "create",
      "E2E System KB",
      "--mode",
      "hybrid",
      "--description",
      "System E2E verification KB",
    ]);
    expect(cKb.exitCode).toBe(0);
    kbId = cKb.stdout.match(/kb_[a-zA-Z0-9]+/)?.[0] ?? "";
    expect(kbId).not.toBe("");
    expect(cli(["kb", "use", kbId]).exitCode).toBe(0);

    const push = cli(["push", docsDir, "--compile"]);
    expect(push.exitCode).toBe(0);
    expect(push.stdout).toContain("Pushed 2 source(s)");

    const enRes = recs(cliJson(["search", "authentication", "--json"]).results);
    expect(enRes.length).toBeGreaterThan(0);
    topHitPage = String(enRes[0]!.page);
    topHitSection = String(enRes[0]!.section);
    expect(
      asArray(
        cliJson(["search", "分布式缓存架构", "--mode", "bm25", "--json"])
          .results,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      asArray(
        cliJson(["search", "HMAC-SHA256", "--mode", "exact", "--json"]).results,
      ).length,
    ).toBeGreaterThan(0);

    const rJson = cliJson([
      "read",
      `${topHitPage}#${topHitSection}`,
      "--provenance",
      "--json",
    ]);
    expect(rJson.kbId).toBe(kbId);
    expect(asArray(rJson.sections).length).toBeGreaterThan(0);
    expect(asArray(asRecord(rJson.provenance).sources).length).toBeGreaterThan(
      0,
    );
    expect(asArray(asRecord(rJson.provenance).claims).length).toBeGreaterThan(
      0,
    );

    const askCli = cli(["ask", "How does token verification work?"]);
    expect(askCli.exitCode).toBe(0);
    expect(askCli.stdout).toContain("kb_search");
    expect(askCli.stdout.trim().length).toBeGreaterThan(40);

    const acts = recs(cliJson(["audit", "--json"]).logs).map((e) =>
      String(e.action),
    );
    for (const a of ["kb.create", "source.create", "compile.trigger"])
      expect(acts).toContain(a);

    expect(cli(["pull", pullDir, "--format", "okf"]).exitCode).toBe(0);
    expect(await Bun.file(path.join(pullDir, "index.md")).text()).toMatch(
      /okf_version:\s*["']?0\.3["']?/,
    );
    const expStore = new FsOkfStorage(pullDir);
    const concepts = await listWikiConceptPaths(expStore, "/");
    expect(concepts.length).toBeGreaterThanOrEqual(2);
    for (const rel of concepts)
      expect(validateOkfFrontmatter(await expStore.read(rel)).valid).toBe(true);

    const mcpProc = Bun.spawn(["node", CLI_BIN, "mcp", "serve"], {
      cwd: rootTmpDir,
      env: cleanEnv({ OKFKB_CONFIG_DIR: cliConfigDir }),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = mcpProc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const respMap = new Map<number, Rec>();
    const waitMap = new Map<number, (m: Rec) => void>();
    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const m = JSON.parse(l.trim()) as Rec;
          if (typeof m.id !== "number") continue;
          const w = waitMap.get(m.id);
          if (w) {
            waitMap.delete(m.id);
            w(m);
          } else respMap.set(m.id, m);
        }
      }
    })();
    const send = (id: number, method: string, params: Rec = {}) => {
      const hit = respMap.get(id);
      if (hit) return (respMap.delete(id), Promise.resolve(hit));
      const p = new Promise<Rec>((res, rej) => {
        const t = setTimeout(() => {
          waitMap.delete(id);
          rej(new Error(`MCP RPC timeout for ${method}`));
        }, 15_000);
        waitMap.set(id, (m) => (clearTimeout(t), res(m)));
      });
      mcpProc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
      return p;
    };
    const callStdioTool = async (id: number, name: string, args: Rec) => {
      const r = asRecord(
        (await send(id, "tools/call", { name, arguments: args })).result,
      );
      expect(r.isError).not.toBe(true);
      return JSON.parse(String(asRecord(asArray(r.content)[0]).text)) as Rec;
    };

    try {
      const initR = await send(1, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "okfkb-e2e", version: "1.0.0" },
      });
      expect(asRecord(initR.result).serverInfo).toBeDefined();
      mcpProc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      const listR = await send(2, "tools/list");
      expect(
        recs(asRecord(listR.result).tools)
          .map((t) => String(t.name))
          .sort(),
      ).toEqual(MCP_TOOLS);

      const hits = recs(
        (await callStdioTool(3, "kb_search", { kbId, query: "authentication" }))
          .results,
      );
      expect(hits.length).toBeGreaterThan(0);

      const rPay = await callStdioTool(4, "kb_read", {
        kbId,
        page: String(hits[0]!.page),
        sections: [String(hits[0]!.section)],
        includeProvenance: true,
      });
      expect(rPay.kbId).toBe(kbId);
      expect(asArray(rPay.sections).length).toBeGreaterThan(0);
      expect(rPay.provenance).toBeDefined();
    } finally {
      await stopProcess(mcpProc);
      await pump.catch(() => undefined);
    }

    const srcs = recs((await api.get(kb(kbId, "/sources"))).sources);
    expect(srcs.length).toBeGreaterThanOrEqual(2);
    const authSrcId = String(
      (
        srcs.find((e) => String(e.name).toLowerCase().includes("auth")) ??
        srcs[0]!
      ).id,
    );

    const chunks = await api.get(
      kb(kbId, `/sources/${authSrcId}/chunks?page=1&pageSize=1&q=HMAC`),
    );
    expect(asRecord(chunks.source).id).toBe(authSrcId);
    const cList = recs(chunks.chunks),
      cPage = asRecord(chunks.pagination);
    expect(cList).toHaveLength(1);
    expect(String(cList[0]!.content)).toContain("HMAC");
    expect(cPage.page).toBe(1);
    expect(cPage.pageSize).toBe(1);
    expect(Number(cPage.total)).toBeGreaterThanOrEqual(1);
    await api.go("GET", kb(kbId, "/sources/src_missing_e2e/chunks"), 404);
  }, 45_000);

  test("Git page revision lifecycle: edit -> history -> unified diff -> rollback", async () => {
    expect(kbId).not.toBe("");
    expect(topHitPage).not.toBe("");
    const pUrl = kb(
      kbId,
      `/pages/content?path=${encodeURIComponent(topHitPage)}`,
    );

    const init = await api.go("GET", pUrl, 200);
    const etag0 = init.headers.get("etag");
    expect(etag0).toBeTruthy();
    expect(init.headers.get("cache-control")).toContain("no-cache");
    await api.go("GET", pUrl, 304, undefined, {
      headers: { "If-None-Match": String(etag0) },
    });

    for (const p of [
      kb(kbId, "/pages"),
      kb(kbId, "/graph"),
      kb(kbId, "/export/okf"),
    ]) {
      const r = await api.go("GET", p, 200);
      expect(r.headers.get("etag")).toBeTruthy();
      await api.go("GET", p, 304, undefined, {
        headers: { "If-None-Match": String(r.headers.get("etag")) },
      });
    }

    const marker = "## E2E Revision Marker";
    const saved = await api.putPage(
      kbId,
      topHitPage,
      `${String(asRecord(init.json?.page).markdown)}\n\n${marker}\n\nAdded for unified diff and rollback E2E test.\n`,
      { commitMessage: "E2E edit revision test" },
    );
    expect(String(asRecord(saved.page).markdown)).toContain(marker);

    const after = await api.go("GET", pUrl, 200, undefined, {
      headers: { "If-None-Match": String(etag0) },
    });
    expect(after.headers.get("etag")).not.toBe(etag0);
    expect(String(asRecord(after.json?.page).markdown)).toContain(marker);

    const revs = recs(
      (
        await api.get(
          kb(kbId, `/pages/history?path=${encodeURIComponent(topHitPage)}`),
        )
      ).revisions,
    );
    expect(revs.length).toBeGreaterThanOrEqual(2);
    const headSha = String(revs[0]!.sha),
      prevSha = String(revs[1]!.sha);

    const diffObj = asRecord(
      (
        await api.get(
          kb(
            kbId,
            `/pages/diff?path=${encodeURIComponent(topHitPage)}&from=${encodeURIComponent(prevSha)}&to=${encodeURIComponent(headSha)}`,
          ),
        )
      ).diff,
    );
    expect(String(diffObj.unifiedDiff)).toContain(marker);
    expect(Number(diffObj.additions)).toBeGreaterThan(0);

    const rb = await api.post(kb(kbId, "/pages/rollback"), {
      path: topHitPage,
      targetSha: prevSha,
      message: "E2E rollback verification",
    });
    expect(String(asRecord(rb.page).markdown)).not.toContain(marker);
  });

  test("split SERVER_ROLE=api + SERVER_ROLE=worker two-process compile handoff", async () => {
    const splitDir = path.join(harness.tmpDir("okfkb-e2e-split-"), "data");
    const apiPort = reservePort(),
      apiUrl = `http://127.0.0.1:${apiPort}`;
    const apiProc = harness.spawnServer(splitDir, "api", DEV_KEY, apiPort);
    await waitForHttp(`${apiUrl}/health/ready`);

    const sApi = createClient(apiUrl, { token: DEV_KEY });
    expect((await createClient(apiUrl).get("/health/ready")).role).toBe("api");
    const sKbId = await sApi.createKb({
      name: "Split Topology KB",
      mode: "docs",
    });
    await sApi.uploadSource(
      sKbId,
      "worker-handoff.md",
      "# Worker Handoff Spec\n\n## Queue Isolation\n\nAPI instances enqueue pending jobs while dedicated worker processes compile OKF v0.3 pages.\n",
    );

    const job = asRecord(
      (await sApi.post(kb(sKbId, "/compile"), { mode: "full" }, 202)).job,
    );
    const jobId = String(job.id);
    expect(job.status).toBe("pending");
    await Bun.sleep(400);
    expect(asRecord((await sApi.get(`/api/v1/jobs/${jobId}`)).job).status).toBe(
      "pending",
    );

    const workerProc = harness.spawnServer(
      splitDir,
      "worker",
      DEV_KEY,
      undefined,
      { WORKER_POLL_MS: "150" },
    );
    let status = "pending";
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      status = String(
        asRecord((await sApi.get(`/api/v1/jobs/${jobId}`)).job).status,
      );
      if (status === "complete" || status === "failed") break;
      await Bun.sleep(200);
    }
    expect(status).toBe("complete");
    expect(
      asArray((await sApi.get(kb(sKbId, "/pages"))).pages).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      asArray((await sApi.search(sKbId, "Queue Isolation")).results).length,
    ).toBeGreaterThan(0);

    await stopProcess(workerProc);
    await stopProcess(apiProc);
  }, 30_000);

  test("common foundation: traceparent, NDJSON spans, pagination, idempotency, error guards, and fail-fast config", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736",
      traceparent = `00-${traceId}-00f067aa0ba902b7-01`;

    const bad = await api.go(
      "POST",
      `${WS}/kbs`,
      400,
      { name: "", mode: "invalid-mode" },
      { headers: { "X-Request-Id": "e2e-validation-001", traceparent } },
    );
    expect(bad.headers.get("x-api-version")).toBe("v1");
    expect(bad.headers.get("x-request-id")).toBe("e2e-validation-001");
    expect(bad.headers.get("traceparent")).toMatch(
      new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`),
    );
    const bErr = asRecord(bad.json?.error);
    expect(["validation_error", "bad_request"]).toContain(String(bErr.code));
    expect(bErr.requestId).toBe("e2e-validation-001");
    expect(bErr.traceId).toBe(traceId);

    const large = await api.post(
      `${WS}/kbs`,
      { name: "Large KB", description: "x".repeat(70_000) },
      413,
    );
    expect(asRecord(large.error).code).toBe("payload_too_large");

    const idemKey = `e2e-idem-${Date.now()}`,
      idemBody = {
        name: "Idempotent E2E KB",
        mode: "docs",
        description: "Created once via Idempotency-Key",
      };
    const created = await api.post(`${WS}/kbs`, idemBody, 201, {
      headers: { "Idempotency-Key": idemKey, traceparent },
    });
    const firstKbId = String(asRecord(created.kb).id);
    const replay = await api.go("POST", `${WS}/kbs`, 201, idemBody, {
      headers: { "Idempotency-Key": idemKey },
    });
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(String(asRecord(replay.json?.kb).id)).toBe(firstKbId);
    const conf = await api.post(
      `${WS}/kbs`,
      { name: "Different Payload KB", mode: "code" },
      409,
      { headers: { "Idempotency-Key": idemKey } },
    );
    expect(asRecord(conf.error).code).toBe("conflict");

    const aP1 = await api.get(
      `${WS}/audit-logs?page=1&pageSize=2&sortOrder=desc`,
    );
    const p1Logs = recs(aP1.logs),
      p1Meta = asRecord(aP1.pagination);
    expect(p1Logs.length).toBeLessThanOrEqual(2);
    expect(p1Meta.page).toBe(1);
    expect(p1Meta.pageSize).toBe(2);
    expect(p1Meta.hasNext).toBe(true);
    expect(typeof p1Meta.nextCursor).toBe("string");
    expect(Number(p1Meta.total)).toBeGreaterThanOrEqual(3);
    expect(
      p1Logs.find((e) => e.action === "kb.create" && e.resourceId === firstKbId)
        ?.traceId,
    ).toBe(traceId);

    const cliAudit = cli([
      "audit",
      "--page",
      "1",
      "--page-size",
      "2",
      "--sort-order",
      "desc",
    ]);
    expect(cliAudit.exitCode).toBe(0);
    expect(cliAudit.stdout).toMatch(/Page 1\/\d+ \(total \d+\)/);

    const kPage = await api.get(`${WS}/kbs?page=1&pageSize=1&sortOrder=desc`);
    expect(asArray(kPage.kbs)).toHaveLength(1);
    expect(asRecord(kPage.pagination).hasNext).toBe(true);

    const logText = await Bun.file(logFilePath).text();
    expect(logText).not.toContain(DEV_KEY);
    const entries = logText
      .trim()
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as Rec);
    expect(
      entries.some(
        (e) => e.traceId === traceId && e.requestId === "e2e-validation-001",
      ),
    ).toBe(true);
    const spans = new Set(
      entries.filter((e) => e.event === "span").map((e) => String(e.spanName)),
    );
    for (const s of ["kb.compile", "kb.search", "kb.read"])
      expect(spans.has(s)).toBe(true);

    const badCfg = Bun.spawnSync(["bun", "run", "src/migrate.ts"], {
      cwd: SERVER_DIR,
      env: cleanEnv({ STORAGE_MODE: "postgres", DATABASE_URL: "" }),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(badCfg.exitCode).not.toBe(0);
    expect(new TextDecoder().decode(badCfg.stderr)).toContain("DATABASE_URL");
  });

  test("project console overview KPIs and workspace member add/update/remove lifecycle", async () => {
    const ov = await api.get(`${WS}/overview`);
    expect(asRecord(ov.workspace).id).toBe("ws-default");
    const sum = asRecord(ov.summary);
    expect(Number(sum.kbCount)).toBeGreaterThanOrEqual(1);
    expect(Number(sum.totalPages)).toBeGreaterThanOrEqual(2);
    expect(Number(sum.totalSources)).toBeGreaterThanOrEqual(2);
    expect(Number(sum.memberCount)).toBeGreaterThanOrEqual(1);

    const kbStats = asRecord(recs(ov.kbs).find((e) => e.id === kbId)?.stats);
    expect(Number(kbStats.pageCount)).toBeGreaterThanOrEqual(2);
    expect(Number(kbStats.sourceCount)).toBeGreaterThanOrEqual(2);
    expect(kbStats.lastJobStatus).toBe("complete");

    const soleOwner = recs((await api.get(WS)).members).find(
      (m) => m.role === "owner",
    );
    expect(soleOwner).toBeDefined();
    const delO = await api.del(`${WS}/members/${String(soleOwner?.id)}`, 409);
    expect(asRecord(delO.error).code).toBe("conflict");

    const added = await api.post(
      `${WS}/members`,
      { email: "e2e-editor@okf-kb.local", name: "E2E Editor", role: "editor" },
      201,
    );
    const memId = String(asRecord(added.member).id);
    expect(
      asRecord(
        (await api.patch(`${WS}/members/${memId}`, { role: "admin" })).member,
      ).role,
    ).toBe("admin");
    expect((await api.del(`${WS}/members/${memId}`)).deleted).toBe(true);
    const logs = recs(
      (await api.get(`${WS}/audit-logs?page=1&pageSize=20&sortOrder=desc`))
        .logs,
    );
    expect(
      logs.find((e) => e.action === "member.remove" && e.resourceId === memId),
    ).toBeDefined();

    const q = `?kbId=${encodeURIComponent(kbId)}`;
    const init = await api.mcp(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "okfkb-scoped-e2e", version: "1.0.0" },
      },
      q,
    );
    expect(init.status).toBe(200);
    expect(asRecord(asRecord(init.json?.result).serverInfo).name).toBe(
      "okf-kb-platform",
    );

    const sKbs = recs((await api.mcpTool("kb_list_kbs", {}, q)).kbs);
    expect(sKbs).toHaveLength(1);
    expect(sKbs[0]!.id).toBe(kbId);

    const sHits = recs(
      (await api.mcpTool("kb_search", { query: "authentication" }, q)).results,
    );
    expect(sHits.length).toBeGreaterThan(0);
    for (const h of sHits) expect(h.kbId).toBe(kbId);

    const hdrRead = await api.mcpTool(
      "kb_read",
      { page: topHitPage, sections: [topHitSection], includeProvenance: true },
      "",
      { "X-OKF-KB-Id": kbId },
    );
    expect(hdrRead.kbId).toBe(kbId);
    expect(asArray(hdrRead.sections).length).toBeGreaterThan(0);
    const hdrSt = await api.mcpTool("kb_compile_status", {}, "", {
      "X-OKF-KB-Id": kbId,
    });
    expect(asArray(hdrSt.jobs).length).toBeGreaterThanOrEqual(1);
  });

  test("pluggable external sync (GitHub + GitLab + Feishu) -> auto OKF v0.3 compile -> canonical external sources", async () => {
    const up = startMockUpstream();
    try {
      const origin = `http://127.0.0.1:${up.port}`;
      const pList = recs((await api.get("/api/v1/connectors/plugins")).plugins);
      expect(pList.map((p) => String(p.id)).sort()).toEqual([
        "feishu",
        "github",
        "gitlab",
        "lark",
      ]);
      const ghGroups = new Set(
        recs(pList.find((p) => p.id === "github")?.configFields).map((f) =>
          String(f.group),
        ),
      );
      for (const g of ["auth", "scope", "advanced"])
        expect(ghGroups.has(g)).toBe(true);
      expect(
        asArray(
          (await cliAsyncJson(["sync", "plugins", "--json"])).json.plugins,
        ),
      ).toHaveLength(4);

      const syncKbId = await api.createKb({
        name: "External Sync KB",
        mode: "docs",
      });
      const uTest = await api.post(kb(syncKbId, "/sync-connections/test"), {
        type: "github",
        config: {
          baseUrl: origin,
          repoUrl: "https://github.com/acme/payments-docs/tree/main/docs",
        },
      });
      const uDet = asRecord(uTest.details);
      expect(uTest.ok).toBe(true);
      expect(uDet.owner).toBe("acme");
      expect(uDet.repo).toBe("payments-docs");
      expect(uDet.defaultBranch).toBe("main");
      expect(asArray(uDet.pathPrefixes)).toEqual(["docs"]);

      const br = await api.post(kb(syncKbId, "/sync-connections/browse"), {
        type: "github",
        config: {
          baseUrl: origin,
          repoUrl: "https://github.com/acme/payments-docs",
        },
        parentId: "__branches__",
      });
      expect(
        recs(br.items).some((b) => b.kind === "branch" && b.name === "main"),
      ).toBe(true);

      const secrets = {
        gh: "ghp_super_secret_e2e_token_999",
        gl: "glpat_super_secret_e2e_888",
        fs: "feishu_app_secret_e2e_777",
      };
      const syncJson = (...args: string[]) =>
        cliAsyncJson(["sync", ...args, "--kb", syncKbId, "--json"]);
      const add = async (args: string[], secret: string, flag: string) => {
        const { raw, json } = await syncJson(
          "add",
          ...args,
          "--base-url",
          origin,
        );
        expect(raw).not.toContain(secret);
        const conn = asRecord(json.connection ?? json);
        expect(asRecord(conn.configSummary)[flag]).toBe(true);
        return String(conn.id);
      };
      const ghId = await add(
        [
          "github",
          "--name",
          "Acme Payments GitHub",
          ..."--owner acme --repo payments-docs --branch main --path docs/ --token".split(
            " ",
          ),
          secrets.gh,
        ],
        secrets.gh,
        "hasToken",
      );
      const glId = await add(
        [
          "gitlab",
          "--name",
          "Risk Engine GitLab",
          ..."--project-id 9001 --branch main --path docs/ --token".split(" "),
          secrets.gl,
        ],
        secrets.gl,
        "hasToken",
      );
      const fsId = await add(
        [
          "feishu",
          "--name",
          "Ops Handbook Feishu",
          ..."--space-id spc_ops_01 --app-id cli_mock_app --app-secret".split(
            " ",
          ),
          secrets.fs,
        ],
        secrets.fs,
        "hasAppSecret",
      );

      const listR = await syncJson("list");
      for (const s of Object.values(secrets))
        expect(listR.raw).not.toContain(s);
      expect(asArray(listR.json.connections)).toHaveLength(3);

      for (const id of [ghId, glId, fsId]) {
        expect((await syncJson("test", id)).json.ok).toBe(true);
        const sr = asRecord((await syncJson("run", id, "--wait")).json.syncRun);
        expect(sr.status).toBe("success");
        expect(Number(sr.itemsAdded)).toBe(1);
        expect(typeof sr.compileJobId).toBe("string");
      }

      const expText = recs((await api.get(kb(syncKbId, "/export/okf"))).files)
        .map((f) => String(f.content))
        .join("\n");
      expect(expText).toContain(
        "github://acme/payments-docs@main/docs/settlement.md",
      );
      expect(expText).toContain(
        `gitlab://127.0.0.1:${up.port}/9001@main/docs/fraud-rules.md`,
      );
      expect(expText).toContain("feishu://spc_ops_01/nod_kyc_01");

      for (const q of ["Clearing Window", "Velocity Limits", "风控复核流程"])
        expect(
          asArray((await api.search(syncKbId, q)).results).length,
        ).toBeGreaterThan(0);

      const nSr = asRecord(
        (await syncJson("run", ghId, "--mode", "incremental")).json.syncRun,
      );
      expect(Number(nSr.itemsAdded)).toBe(0);
      expect(Number(nSr.itemsUpdated)).toBe(0);
      expect(
        asArray((await syncJson("logs", ghId)).json.logs).length,
      ).toBeGreaterThanOrEqual(2);
      for (const id of [ghId, glId, fsId])
        expect(
          (await cliAsync(["sync", "delete", id, "--kb", syncKbId])).exitCode,
        ).toBe(0);

      const chat = await api.chat({
        workspaceId: "ws-default",
        kbIds: [syncKbId],
        messages: [
          {
            id: "e2e-u1",
            role: "user",
            parts: [{ type: "text", text: "What is the Clearing Window?" }],
          },
        ],
      });
      expect(chat.status).toBe(200);
      expect(chat.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
      for (const m of "start tool-input-available tool-output-available text-delta data-citations source-document data-meta finish".split(
        " ",
      ))
        expect(chat.text).toContain(`"type":"${m}"`);
    } finally {
      up.stop(true);
    }
  }, 45_000);
});
