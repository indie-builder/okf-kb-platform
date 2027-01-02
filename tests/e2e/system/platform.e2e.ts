import { SQL } from "bun";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "e2e";
import { createHmac } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  assertSafeOutboundUrl,
  feishuConnectorPlugin,
  safeFetchWithPolicy,
  webCrawlConnectorPlugin,
} from "../../../apps/server/src/connectors/external/index.js";
import { workspaceSystemPrincipal } from "../../../apps/server/src/services/auth.js";
import { AppError } from "../../../apps/server/src/services/errors.js";
import { autoGenerateScenariosForKb } from "../../../apps/server/src/services/kb/auto-scenario-ops.js";
import { buildSourceCatalog } from "../../../apps/server/src/services/kb/compile-ops.js";
import { loadKbRepoFiles } from "../../../apps/server/src/services/kb/scenario-ops.js";
import { isMissingObjectError } from "../../../apps/server/src/services/object-store.js";
import { readSourceDocumentWithRetry } from "../../../apps/server/src/services/storage-manager.js";
import {
  FsOkfStorage,
  listWikiConceptPaths,
  parseFrontmatterFields,
  readScenario,
  snapshotSources,
  validateOkfFrontmatter,
} from "../../../packages/okf-core/dist/index.js";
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
  "0001_initial 0002_paradedb_indexes 0003_audit_logs 0004_audit_trace_id 0005_performance_indexes 0006_external_sync 0007_cjk_and_chunk_search 0008_users_auth_rbac 0009_chat_and_qa_profile 0010_kb_proposals 0011_hybrid_embeddings 0012_faq_usage 0013_drop_embeddings 0014_normalize_jsonb 0015_knowledge_requests 0016_scenario_evaluations 0017_livex_capabilities 0018_auto_provisioning 0019_eval_suites 0020_attested_computations 0021_db_hardening_schema 0022_db_hardening_indexes 0023_db_hardening_validate".split(
    " ",
  );
const MCP_TOOLS =
  "kb_ask kb_attest_computation kb_begin kb_benchmark_run kb_benchmark_runs kb_business_graph kb_check_diff kb_check_duplicate kb_compile kb_compile_scenario kb_compile_status kb_context kb_create kb_eval_generate kb_eval_run kb_eval_suites kb_evaluate_scenarios kb_fact_sweep kb_finish kb_impact_analysis kb_ingest_source kb_inspect_page_claims kb_ledger_get kb_ledger_open kb_ledger_record kb_list_computations kb_list_connector_plugins kb_list_faqs kb_list_kbs kb_list_proposals kb_list_requests kb_list_scenarios kb_list_workspaces kb_migrate_v03 kb_next_page kb_proposal_rebase kb_propose_page kb_pull_patterns kb_read kb_read_batch kb_read_evidence kb_request_knowledge kb_review_proposal kb_save_domain kb_save_scenario kb_scenario_audit kb_scenario_runs kb_search kb_share_pattern kb_submit_page kb_submit_plan kb_sync_browse kb_sync_delete kb_sync_list kb_sync_logs kb_sync_provision kb_sync_provision_status kb_sync_run kb_sync_test kb_sync_upsert kb_verify_page".split(
    " ",
  );

interface MockGitHubState {
  sha: string;
  blobSha: string;
  markdown: string;
}

function startMockUpstream(opts?: {
  github?: MockGitHubState;
  concurrentGate?: Promise<void>;
  onFeishuAuth?: (payload: Rec) => void;
}) {
  const gh = opts?.github ?? {
    sha: "abc123def456",
    blobSha: "blob-settlement-1",
    markdown:
      "# Cross-Border Settlement\n\n## Clearing Window\n\nCross-border clearing batches settle every T+1 business day with idempotent ledger entries.\n",
  };
  const concurrentMd =
    "# Concurrent Provisioning\n\n## Active Deduplication\n\nConcurrent provisioning requests for the same canonical source reuse the active operation.\n";
  const sharedInstanceAMd =
    "# Shared Repo Instance A\n\n## Instance A Overview\n\nInstance A content served from primary GitHub instance.\n";
  const jsonRoutes = JSON.parse(
    `{"/repos/acme/payments-docs":{"id":42,"name":"payments-docs","full_name":"acme/payments-docs","default_branch":"main","html_url":"https://github.com/acme/payments-docs"},"/repos/acme/payments-docs/branches":[{"name":"main"},{"name":"release/v1"}],"/repos/acme/concurrent-docs":{"id":43,"name":"concurrent-docs","full_name":"acme/concurrent-docs","default_branch":"main","html_url":"https://github.com/acme/concurrent-docs"},"/repos/acme/shared-repo":{"id":201,"name":"shared-repo","full_name":"acme/shared-repo","default_branch":"main","html_url":"https://github.com/acme/shared-repo"},"/api/v4/projects/9001":{"id":9001,"name":"risk-engine","path_with_namespace":"core/risk-engine","default_branch":"main","web_url":"https://gitlab.internal/core/risk-engine"},"/api/v4/projects/9001/repository/branches/main":{"name":"main","commit":{"id":"glcommit789"}},"/api/v4/projects/9001/repository/tree":[{"id":"glblob1","name":"fraud-rules.md","type":"blob","path":"docs/fraud-rules.md"}],"/open-apis/auth/v3/tenant_access_token/internal":{"code":0,"tenant_access_token":"t-mock-feishu-token","expire":7200},"/open-apis/wiki/v2/spaces":{"code":0,"data":{"items":[{"space_id":"spc_ops_01","name":"Ops Handbook","description":"Internal operations handbook"}],"has_more":false}},"/open-apis/wiki/v2/spaces/spc_ops_01/nodes":{"code":0,"data":{"items":[{"space_id":"spc_ops_01","node_token":"nod_kyc_01","obj_token":"doc_kyc_01","obj_type":"docx","has_child":false,"title":"商户入网审核规范","obj_edit_time":"1735200000"}],"has_more":false}},"/open-apis/docx/v1/documents/doc_kyc_01/blocks":{"code":0,"data":{"items":[{"block_id":"b1","block_type":1,"children":["b2","b3"],"page":{"elements":[{"text_run":{"content":"商户入网审核规范"}}]}},{"block_id":"b2","parent_id":"b1","block_type":4,"heading2":{"elements":[{"text_run":{"content":"风控复核流程"}}]}},{"block_id":"b3","parent_id":"b1","block_type":2,"text":{"elements":[{"text_run":{"content":"所有跨境商户在开通结算通道前必须完成合规风控复核与材料归档。"}}]}}],"has_more":false}}}`,
  ) as Rec;
  jsonRoutes["/open-apis/wiki/v2/spaces/spc_scope/nodes"] = {
    code: 0,
    data: {
      items: [
        {
          node_token: "nod_other",
          obj_token: "doc_other",
          obj_type: "docx",
          title: "其他资料",
        },
        {
          node_token: "nod_kyc_01",
          obj_token: "doc_kyc_01",
          obj_type: "docx",
          title: "商户入网审核规范",
        },
      ],
      has_more: false,
    },
  };
  jsonRoutes["/open-apis/docx/v1/documents/doc_other/blocks"] = {
    code: 0,
    data: {
      items: [
        {
          block_id: "b4",
          block_type: 2,
          text: { elements: [{ text_run: { content: "不在同步范围内" } }] },
        },
      ],
      has_more: false,
    },
  };
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const p = new URL(req.url).pathname;
      const pNorm = p.replace(
        /^\/repos\/acme\/payments-docs(?=\/|$)/iu,
        "/repos/acme/payments-docs",
      );
      if (
        p === "/open-apis/auth/v3/tenant_access_token/internal" &&
        opts?.onFeishuAuth
      ) {
        opts.onFeishuAuth(asRecord(await req.json()));
        return Response.json(jsonRoutes[p]);
      }
      const fanoutMatch = /^\/repos\/acme\/(fanout-[1-5])(?:\/(.*))?$/u.exec(p);
      if (fanoutMatch) {
        const repo = fanoutMatch[1]!;
        const sub = fanoutMatch[2] ?? "";
        const num = Number(repo.slice("fanout-".length));
        const sha = `fanout-${num}-sha`;
        const blobSha = `blob-fanout-${num}`;
        const md = `# Fanout Service ${num}\n\n## Partition Routing\n\nFanout service ${num} handles partition ${num} without advisory lock contention.\n`;
        if (!sub) {
          return Response.json({
            id: 100 + num,
            name: repo,
            full_name: `acme/${repo}`,
            default_branch: "main",
            html_url: `https://github.com/acme/${repo}`,
          });
        }
        if (sub === "commits/main") return Response.json({ sha });
        if (sub === `git/trees/${sha}`) {
          return Response.json({
            sha,
            truncated: false,
            tree: [
              {
                path: "docs/service.md",
                type: "blob",
                sha: blobSha,
                size: Buffer.byteLength(md, "utf8"),
              },
            ],
          });
        }
        if (sub === "contents/docs/service.md") {
          return Response.json({
            path: "docs/service.md",
            sha: blobSha,
            encoding: "base64",
            content: Buffer.from(md, "utf8").toString("base64"),
          });
        }
      }
      if (p === "/repos/acme/shared-repo/commits/main") {
        return Response.json({ sha: "shared-a-sha" });
      }
      if (p === "/repos/acme/shared-repo/git/trees/shared-a-sha") {
        return Response.json({
          sha: "shared-a-sha",
          truncated: false,
          tree: [
            {
              path: "docs/readme.md",
              type: "blob",
              sha: "blob-shared-a",
              size: Buffer.byteLength(sharedInstanceAMd, "utf8"),
            },
          ],
        });
      }
      if (p === "/repos/acme/shared-repo/contents/docs/readme.md") {
        return Response.json({
          path: "docs/readme.md",
          sha: "blob-shared-a",
          encoding: "base64",
          content: Buffer.from(sharedInstanceAMd, "utf8").toString("base64"),
        });
      }
      if (p === "/repos/acme/concurrent-docs/commits/main") {
        if (opts?.concurrentGate) {
          await Promise.race([opts.concurrentGate, Bun.sleep(2_000)]);
        }
        return Response.json({ sha: "conc123sha" });
      }
      if (p === "/repos/acme/concurrent-docs/git/trees/conc123sha") {
        return Response.json({
          sha: "conc123sha",
          truncated: false,
          tree: [
            {
              path: "docs/concurrency.md",
              type: "blob",
              sha: "blob-conc-1",
              size: Buffer.byteLength(concurrentMd, "utf8"),
            },
          ],
        });
      }
      if (p === "/repos/acme/concurrent-docs/contents/docs/concurrency.md") {
        return Response.json({
          path: "docs/concurrency.md",
          sha: "blob-conc-1",
          encoding: "base64",
          content: Buffer.from(concurrentMd, "utf8").toString("base64"),
        });
      }
      if (pNorm === "/repos/acme/payments-docs/commits/main") {
        return Response.json({ sha: gh.sha });
      }
      if (pNorm === `/repos/acme/payments-docs/git/trees/${gh.sha}`) {
        return Response.json({
          sha: gh.sha,
          truncated: false,
          tree: [
            {
              path: "docs/settlement.md",
              type: "blob",
              sha: gh.blobSha,
              size: Buffer.byteLength(gh.markdown, "utf8"),
            },
          ],
        });
      }
      if (pNorm === "/repos/acme/payments-docs/contents/docs/settlement.md") {
        return Response.json({
          path: "docs/settlement.md",
          sha: gh.blobSha,
          encoding: "base64",
          content: Buffer.from(gh.markdown, "utf8").toString("base64"),
        });
      }
      if (
        decodeURIComponent(p) ===
        "/api/v4/projects/9001/repository/files/docs/fraud-rules.md/raw"
      ) {
        return new Response(
          "# Risk Engine Rules\n\n## Velocity Limits\n\nGitLab velocity guardrails reject burst transactions exceeding merchant thresholds.\n",
          { status: 200, headers: { "Content-Type": "text/plain" } },
        );
      }
      return pNorm in jsonRoutes
        ? Response.json(jsonRoutes[pNorm])
        : new Response("Not Found", { status: 404 });
    },
  });
}

describe(
  "OKF-KB platform system E2E",
  { serial: true, platforms: ["system"] },
  () => {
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

      const databaseUrl = await harness.database();
      const migrateEnv = cleanEnv({
        DATA_DIR: dataDir,
        DATABASE_URL: databaseUrl,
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
      harness.spawnServer(dataDir, databaseUrl, "all", DEV_KEY, port, {
        LOG_LEVEL: "info",
        LOG_FILE: logFilePath,
        MAX_JSON_BODY_BYTES: "65536",
        RATE_LIMIT_RPM: "10000",
      });
      await waitForHttp(`${baseUrl}/health/ready`);
      harness.markSharedBoots();
    });

    afterEach(() => harness.cleanupTestBoots());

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
      expect(ready.storageMode).toBe("postgres");
      expect(asRecord(c.database).ok).toBe(true);
      expect(typeof asRecord(c.database).latencyMs).toBe("number");
      expect(asRecord(c.objectStore).ok).toBe(true);
      expect(asRecord(c.objectStore).backend).toBe("local");

      const oapi = await pub.get("/openapi.json");
      expect(oapi.openapi).toBe("3.1.0");
      expect(recs(oapi.servers)[0]?.url).toBe(baseUrl);
      const schemas = asRecord(asRecord(oapi.components).schemas);
      const errEnvelope = asRecord(schemas.StandardErrorEnvelope);
      expect(errEnvelope.type).toBe("object");
      expect(asRecord(errEnvelope.properties).error).toBeDefined();

      const paths = asRecord(oapi.paths);
      for (const p of "/health/ready /api/v1/search /api/v1/workspaces/{wsId}/audit-logs /api/v1/workspaces/{wsId}/overview /api/v1/workspaces/{wsId}/members/{memberId} /mcp".split(
        " ",
      ))
        expect(paths[p]).toBeDefined();

      const httpMethods = ["get", "post", "put", "patch", "delete", "head"];
      const allOps = Object.entries(paths).flatMap(([routePath, rawItem]) => {
        const item = asRecord(rawItem);
        return httpMethods
          .filter((method) => item[method] !== undefined)
          .map((method) => ({
            method: method.toUpperCase(),
            path: routePath,
            op: asRecord(item[method]),
          }));
      });
      const v1Ops = allOps.filter((entry) => entry.path.startsWith("/api/v1/"));
      expect(v1Ops.length).toBe(152);
      expect(allOps.length).toBe(paths["/metrics"] !== undefined ? 162 : 161);

      const opByKey = new Map(
        allOps.map((entry) => [`${entry.method} ${entry.path}`, entry.op]),
      );
      const requiredOperations = [
        "GET /api/health",
        "GET /mcp",
        "POST /mcp",
        "DELETE /mcp",
        "POST /api/v1/workspaces/{wsId}/sync/provision",
        "GET /api/v1/workspaces/{wsId}/sync/operations",
        "GET /api/v1/workspaces/{wsId}/sync/operations/{opId}",
        "GET /api/v1/kbs/{kbId}/benchmarks",
        "GET /api/v1/kbs/{kbId}/benchmarks/{runId}",
        "POST /api/v1/kbs/{kbId}/benchmarks/run",
        "POST /api/v1/kbs/{kbId}/benchmarks/rerun",
        "GET /api/v1/kbs/{kbId}/business-graph",
        "POST /api/v1/kbs/{kbId}/impact-analysis",
        "GET /api/v1/kbs/{kbId}/ledgers",
        "POST /api/v1/kbs/{kbId}/ledgers",
        "GET /api/v1/kbs/{kbId}/ledgers/{ledgerId}",
        "POST /api/v1/kbs/{kbId}/ledgers/{ledgerId}/events",
        "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/rebase",
        "GET /api/v1/kbs/{kbId}/requests/{requestId}",
        "POST /api/v1/kbs/{kbId}/scenarios/audit",
        "GET /api/v1/kbs/{kbId}/scenarios/audits",
        "GET /api/v1/kbs/{kbId}/scenarios/audits/{auditId}",
        "POST /api/v1/kbs/{kbId}/facts/sweep",
        "GET /api/v1/kbs/{kbId}/pages/content",
        "PUT /api/v1/kbs/{kbId}/pages/content",
        "DELETE /api/v1/kbs/{kbId}/pages/content",
        "POST /api/v1/kbs/{kbId}/bundle/push",
        "GET /api/v1/kbs/{kbId}/export/viz",
        "POST /api/v1/webhooks/sync/{connId}",
        "GET /api/v1/kbs/{kbId}/eval-suites",
        "POST /api/v1/kbs/{kbId}/eval-suites/{suiteId}/run",
        "POST /api/v1/kbs/{kbId}/scenarios/evaluate",
        "GET /api/v1/kbs/{kbId}/scenarios/evaluations",
        "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/approve",
        "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/reject",
      ];
      for (const key of requiredOperations) {
        expect(opByKey.get(key)).toBeDefined();
      }

      const isNullOnlySchema = (raw: unknown) => {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw))
          return false;
        const rec = raw as Rec;
        return (
          rec.type === "null" ||
          (Array.isArray(rec.type) &&
            rec.type.length === 1 &&
            rec.type[0] === "null")
        );
      };
      const isConcreteSchema = (
        raw: unknown,
        seen: ReadonlySet<string> = new Set(),
      ): boolean => {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw))
          return false;
        const rec = raw as Rec;
        if (typeof rec.$ref === "string") {
          const prefix = "#/components/schemas/";
          if (!rec.$ref.startsWith(prefix)) return false;
          const name = rec.$ref.slice(prefix.length);
          if (!Object.hasOwn(schemas, name)) return false;
          if (seen.has(name)) return true;
          const next = new Set(seen);
          next.add(name);
          return isConcreteSchema(schemas[name], next);
        }
        for (const combinator of ["oneOf", "anyOf"] as const) {
          const branches = rec[combinator];
          if (Array.isArray(branches) && branches.length > 0) {
            const nonNull = branches.filter((item) => !isNullOnlySchema(item));
            return (
              nonNull.length > 0 &&
              nonNull.every((item) => isConcreteSchema(item, seen))
            );
          }
        }
        if (Array.isArray(rec.allOf) && rec.allOf.length > 0) {
          return rec.allOf.some((item) => isConcreteSchema(item, seen));
        }
        if (
          (Array.isArray(rec.enum) && rec.enum.length > 0) ||
          "const" in rec ||
          "not" in rec
        )
          return true;
        if (
          rec.additionalProperties !== undefined &&
          rec.additionalProperties !== false
        )
          return true;
        if (
          typeof rec.patternProperties === "object" &&
          rec.patternProperties !== null &&
          !Array.isArray(rec.patternProperties) &&
          Object.keys(rec.patternProperties).length > 0
        )
          return true;
        const types = Array.isArray(rec.type)
          ? rec.type.filter((item): item is string => typeof item === "string")
          : typeof rec.type === "string"
            ? [rec.type]
            : [];
        const nonNullTypes = types.filter((item) => item !== "null");
        if (
          nonNullTypes.includes("array") ||
          "items" in rec ||
          "prefixItems" in rec
        ) {
          if (Array.isArray(rec.prefixItems) && rec.prefixItems.length > 0) {
            if (!rec.prefixItems.every((item) => isConcreteSchema(item, seen)))
              return false;
            if (
              "items" in rec &&
              rec.items !== false &&
              !isConcreteSchema(rec.items, seen)
            )
              return false;
            return true;
          }
          return "items" in rec && isConcreteSchema(rec.items, seen);
        }
        if (
          typeof rec.properties === "object" &&
          rec.properties !== null &&
          !Array.isArray(rec.properties)
        )
          return Object.keys(rec.properties).length > 0;
        if (nonNullTypes.length > 0) {
          if (nonNullTypes.length === 1 && nonNullTypes[0] === "object")
            return false;
          return true;
        }
        return false;
      };
      expect(isConcreteSchema({})).toBe(false);
      expect(isConcreteSchema({ type: "object", properties: {} })).toBe(false);
      expect(
        isConcreteSchema({
          type: "array",
          items: { type: "object", properties: {} },
        }),
      ).toBe(false);
      expect(isConcreteSchema({ type: "array" })).toBe(false);
      const bodylessMutationKeys = new Set([
        "POST /api/v1/auth/logout",
        "POST /api/v1/auth/logout-all",
        "POST /api/v1/kbs/{kbId}/sources/{sourceId}/sync",
        "POST /api/v1/kbs/{kbId}/reindex",
        "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/rebase",
        "POST /api/v1/kbs/{kbId}/sync-connections/{connId}/test",
      ]);
      const bodylessResponseKeys = new Set([
        "POST /mcp 202",
        "DELETE /mcp 200",
      ]);
      for (const { method, path: routePath, op } of allOps) {
        const key = `${method} ${routePath}`;
        if (["POST", "PUT", "PATCH"].includes(method)) {
          if (bodylessMutationKeys.has(key)) {
            expect(op.requestBody).toBeUndefined();
          } else {
            const reqMedia = Object.values(
              asRecord(asRecord(op.requestBody).content),
            );
            expect(reqMedia.length).toBeGreaterThan(0);
            for (const media of reqMedia) {
              expect(isConcreteSchema(asRecord(media).schema)).toBe(true);
            }
          }
        }
        const responses = asRecord(op.responses);
        for (const [status, rawResp] of Object.entries(responses)) {
          const resp = asRecord(rawResp);
          if (
            status === "304" ||
            bodylessResponseKeys.has(`${key} ${status}`)
          ) {
            expect(resp.content).toBeUndefined();
          } else {
            const mediaEntries = Object.values(asRecord(resp.content));
            expect(mediaEntries.length).toBeGreaterThan(0);
            for (const media of mediaEntries) {
              expect(isConcreteSchema(asRecord(media).schema)).toBe(true);
            }
          }
        }
      }
      const sampledBodyOps = [
        "POST /api/v1/workspaces/{wsId}/sync/provision",
        "POST /api/v1/kbs/{kbId}/facts/sweep",
        "PUT /api/v1/kbs/{kbId}/pages/content",
        "POST /api/v1/kbs/{kbId}/bundle/push",
        "POST /api/v1/webhooks/sync/{connId}",
        "POST /api/v1/search",
        "POST /api/v1/kbs/{kbId}/benchmarks/run",
      ];
      for (const key of sampledBodyOps) {
        const op = asRecord(opByKey.get(key));
        const reqContent = asRecord(asRecord(op.requestBody).content);
        const reqMedia = Object.values(reqContent);
        expect(reqMedia.length).toBeGreaterThan(0);
        for (const media of reqMedia) {
          expect(isConcreteSchema(asRecord(media).schema)).toBe(true);
        }
        const responses = asRecord(op.responses);
        const okEntries = Object.entries(responses).filter(([code]) =>
          /^2\d\d$/u.test(code),
        );
        expect(okEntries.length).toBeGreaterThan(0);
        for (const [, rawResp] of okEntries) {
          const mediaEntries = Object.values(
            asRecord(asRecord(rawResp).content),
          );
          expect(mediaEntries.length).toBeGreaterThan(0);
          for (const media of mediaEntries) {
            expect(isConcreteSchema(asRecord(media).schema)).toBe(true);
          }
        }
        const errEntries = Object.entries(responses).filter(([code]) =>
          /^[45]\d\d$/u.test(code),
        );
        expect(errEntries.length).toBeGreaterThan(0);
        for (const [, rawResp] of errEntries) {
          const errSchema = asRecord(
            asRecord(asRecord(rawResp).content)["application/json"],
          ).schema;
          expect(asRecord(errSchema).$ref).toBe(
            "#/components/schemas/StandardErrorEnvelope",
          );
        }
      }
      const healthReadyResps = asRecord(
        asRecord(opByKey.get("GET /health/ready")).responses,
      );
      for (const status of ["200", "503"] as const) {
        expect(
          isConcreteSchema(
            asRecord(
              asRecord(asRecord(healthReadyResps[status]).content)[
                "application/json"
              ],
            ).schema,
          ),
        ).toBe(true);
      }

      const postMcpResps = asRecord(
        asRecord(opByKey.get("POST /mcp")).responses,
      );
      expect(asRecord(postMcpResps["202"]).content).toBeUndefined();
      for (const status of ["406", "415"] as const) {
        expect(
          isConcreteSchema(
            asRecord(
              asRecord(asRecord(postMcpResps[status]).content)[
                "application/json"
              ],
            ).schema,
          ),
        ).toBe(true);
      }
      const getMcpResps = asRecord(asRecord(opByKey.get("GET /mcp")).responses);
      expect(
        isConcreteSchema(
          asRecord(
            asRecord(asRecord(getMcpResps["406"]).content)["application/json"],
          ).schema,
        ),
      ).toBe(true);
      const deleteMcpResps = asRecord(
        asRecord(opByKey.get("DELETE /mcp")).responses,
      );
      expect(deleteMcpResps["200"]).toBeDefined();
      expect(asRecord(deleteMcpResps["200"]).content).toBeUndefined();

      const mcpUnionRefs = (resp: Rec) => {
        const schema = asRecord(
          asRecord(asRecord(resp.content)["application/json"]).schema,
        );
        expect(isConcreteSchema(schema)).toBe(true);
        const branches = recs(schema.anyOf ?? schema.oneOf);
        return new Set(
          branches
            .map((b) => (typeof b.$ref === "string" ? b.$ref : ""))
            .filter(Boolean),
        );
      };
      for (const [mcpKey, unionStatuses] of [
        ["POST /mcp", ["400", "413"]],
        ["GET /mcp", ["400"]],
        ["DELETE /mcp", ["400", "413"]],
      ] as const) {
        const resps = asRecord(asRecord(opByKey.get(mcpKey)).responses);
        expect(
          asRecord(
            asRecord(
              asRecord(asRecord(resps["404"]).content)["application/json"],
            ).schema,
          ).$ref,
        ).toBe("#/components/schemas/StandardErrorEnvelope");
        for (const status of unionStatuses) {
          const refs = mcpUnionRefs(asRecord(resps[status]));
          expect(refs.has("#/components/schemas/StandardErrorEnvelope")).toBe(
            true,
          );
          expect(refs.has("#/components/schemas/McpJsonRpcErrorResponse")).toBe(
            true,
          );
        }
      }

      const authSetupResps = asRecord(
        asRecord(opByKey.get("POST /api/v1/auth/setup")).responses,
      );
      expect(authSetupResps["201"]).toBeDefined();
      expect(authSetupResps["200"]).toBeUndefined();

      const createWsOp = asRecord(opByKey.get("POST /api/v1/workspaces"));
      const createWsIdemParam = recs(createWsOp.parameters).find(
        (p) =>
          p.in === "header" &&
          String(p.name).toLowerCase() === "idempotency-key",
      );
      expect(createWsIdemParam).toBeDefined();
      expect(isConcreteSchema(createWsIdemParam?.schema)).toBe(true);
      const createWsResps = asRecord(createWsOp.responses);
      for (const status of ["201", "400"] as const) {
        const hdrs = asRecord(asRecord(createWsResps[status]).headers);
        const replayKey = Object.keys(hdrs).find(
          (k) => k.toLowerCase() === "idempotency-replayed",
        );
        expect(replayKey).toBeDefined();
        expect(isConcreteSchema(asRecord(hdrs[replayKey!]).schema)).toBe(true);
      }
      const createWs500Headers = asRecord(createWsResps["500"]).headers;
      expect(
        createWs500Headers !== undefined &&
          Object.keys(asRecord(createWs500Headers)).some(
            (k) => k.toLowerCase() === "idempotency-replayed",
          ),
      ).toBe(false);

      const sourcesReqContent = asRecord(
        asRecord(
          asRecord(opByKey.get("POST /api/v1/kbs/{kbId}/sources")).requestBody,
        ).content,
      );
      for (const mt of ["application/json", "multipart/form-data"] as const) {
        expect(isConcreteSchema(asRecord(sourcesReqContent[mt]).schema)).toBe(
          true,
        );
      }

      const ask200Content = asRecord(
        asRecord(
          asRecord(asRecord(opByKey.get("POST /api/v1/ask")).responses)["200"],
        ).content,
      );
      for (const mt of ["application/json", "text/event-stream"] as const) {
        expect(isConcreteSchema(asRecord(ask200Content[mt]).schema)).toBe(true);
      }

      const listPagesResps = asRecord(
        asRecord(opByKey.get("GET /api/v1/kbs/{kbId}/pages")).responses,
      );
      for (const status of ["200", "304"] as const) {
        const hdrs = asRecord(asRecord(listPagesResps[status]).headers);
        const etagKey = Object.keys(hdrs).find(
          (k) => k.toLowerCase() === "etag",
        );
        expect(etagKey).toBeDefined();
        expect(isConcreteSchema(asRecord(hdrs[etagKey!]).schema)).toBe(true);
      }

      const webhookSec = recs(
        asRecord(opByKey.get("POST /api/v1/webhooks/sync/{connId}")).security,
      );
      expect(webhookSec.some((s) => "webhookGithubSig" in s)).toBe(true);
      expect(webhookSec.some((s) => "webhookGitlabToken" in s)).toBe(true);

      const securitySchemes = asRecord(
        asRecord(oapi.components).securitySchemes,
      );
      if (paths["/metrics"] !== undefined) {
        const metricsOp = asRecord(opByKey.get("GET /metrics"));
        const metricsSec = recs(metricsOp.security);
        expect(metricsSec.some((s) => "metricsBearerAuth" in s)).toBe(true);
        expect(metricsSec.some((s) => "metricsHeaderAuth" in s)).toBe(true);
        expect(
          isConcreteSchema(
            asRecord(
              asRecord(asRecord(asRecord(metricsOp.responses)["200"]).content)[
                "text/plain"
              ],
            ).schema,
          ),
        ).toBe(true);
      } else {
        expect(securitySchemes.metricsBearerAuth).toBeUndefined();
        expect(securitySchemes.metricsHeaderAuth).toBeUndefined();
      }

      const putPageResps = asRecord(
        asRecord(opByKey.get("PUT /api/v1/kbs/{kbId}/pages/content")).responses,
      );
      const putPage200Headers = asRecord(asRecord(putPageResps["200"]).headers);
      expect(isConcreteSchema(asRecord(putPage200Headers.etag).schema)).toBe(
        true,
      );
      expect(
        asRecord(
          asRecord(
            asRecord(asRecord(putPageResps["412"]).content)["application/json"],
          ).schema,
        ).$ref,
      ).toBe("#/components/schemas/StandardErrorEnvelope");

      const vizResps = asRecord(
        asRecord(opByKey.get("GET /api/v1/kbs/{kbId}/export/viz")).responses,
      );
      expect(vizResps["304"]).toBeUndefined();
      const vizResp = asRecord(vizResps["200"]);
      expect(
        isConcreteSchema(
          asRecord(asRecord(vizResp.content)["text/html"]).schema,
        ),
      ).toBe(true);

      const docs = await pub.go("GET", "/docs", 200);
      expect(docs.headers.get("content-type")).toContain("text/html");
      expect(docs.text).toContain("/openapi.json");
      expect(docs.text).toContain('redirect: "error"');
      expect(docs.text).toContain("resolved.href");
      expect(docs.text).not.toContain("innerHTML");
      expect(docs.text).not.toContain("okf_dev_local_key");

      const miss = await api.go(
        "GET",
        "/api/v1/does-not-exist",
        404,
        undefined,
        {
          headers: { "X-Request-Id": "e2e-404-trace" },
        },
      );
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
        logs.find(
          (e) => e.action === "api_key.create" && e.resourceId === keyId,
        )?.requestId,
      ).toBe("e2e-create-viewer-key");
      await api.del(`${WS}/api-keys/${keyId}`);
      await viewer.go("GET", "/api/v1/workspaces", 401);
    });

    test(
      "compiled okfkb CLI flow: login, doctor, kb create, push --compile, EN/ZH search, read, ask SSE, audit, pull OKF v0.3, mcp serve",
      { timeout: 45_000 },
      async () => {
        const docsDir = path.join(rootTmpDir, "docs-input"),
          pullDir = path.join(rootTmpDir, "okf-export");
        await Bun.write(
          path.join(docsDir, "auth-and-retrieval.md"),
          "# Authentication and Retrieval Architecture\n\n## Token Verification Flow\n\nRequests authenticate with workspace-scoped HMAC-SHA256 API keys via Bearer or X-API-Key headers.\nRBAC enforces viewer, editor, admin, and owner permissions on all endpoints.\n\n## Distributed Cache and OKF Section Search\n\n系统采用分布式缓存架构与纯 OKF 章节检索，结合 BM25 倒排权重与中文三元组精准定位章节。\n",
        );
        await Bun.write(
          path.join(docsDir, "operations-runbook.md"),
          "# Operations Runbook\n\n## Split API and Worker Topology\n\nAPI pods serve HTTP and Remote MCP while worker pods claim pending compile jobs from PostgreSQL.\n\n## 中文治理与审计\n\n所有知识库变更都会写入企业级审计日志并保留完整的 Git 版本历史。\n",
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
        expect(
          recs(docJ.checks).find((c) => c.name === "database")?.status,
        ).toBe("pass");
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

        const enRes = recs(
          cliJson(["search", "authentication", "--json"]).results,
        );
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
            cliJson(["search", "HMAC-SHA256", "--mode", "exact", "--json"])
              .results,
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
        expect(
          asArray(asRecord(rJson.provenance).sources).length,
        ).toBeGreaterThan(0);
        expect(
          asArray(asRecord(rJson.provenance).claims).length,
        ).toBeGreaterThan(0);

        expect(enRes[0]!.trustTier).toBe("machine-confirmed");
        expect(
          recs((await api.get(kb(kbId, "/lint"))).warnings).filter(
            (w) => w.code === "stale_verification",
          ),
        ).toEqual([]);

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
          expect(validateOkfFrontmatter(await expStore.read(rel)).valid).toBe(
            true,
          );

        const restoredId = await api.createKb({
          name: "CLI restored wiki",
          mode: "docs",
        });
        const protocol = "# Vault schema\n";
        await expStore.write("GEMINI.md", protocol);
        const restored = await cliAsyncJson([
          "kb",
          "import",
          pullDir,
          "--kb",
          restoredId,
          "--json",
        ]);
        expect(restored.json.pageCount).toBe(concepts.length);
        const restoredFiles = recs(
          (await api.get(kb(restoredId, "/export/okf"))).files,
        );
        expect(restoredFiles.find((f) => f.path === "GEMINI.md")?.content).toBe(
          protocol,
        );
        for (const path of ["log.md", "wiki/index.md"])
          expect(restoredFiles.find((f) => f.path === path)?.content).toBe(
            await expStore.read(path),
          );
        const origIndex = await expStore.read("index.md");
        const restoredIndex = String(
          restoredFiles.find((f) => f.path === "index.md")?.content ?? "",
        );
        expect(origIndex).toContain(`x-okfkb-kb-id: "${kbId}"`);
        expect(restoredIndex).toContain(`x-okfkb-kb-id: "${restoredId}"`);
        expect(restoredIndex).toBe(
          origIndex.replace(
            `x-okfkb-kb-id: "${kbId}"`,
            `x-okfkb-kb-id: "${restoredId}"`,
          ),
        );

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
          return JSON.parse(
            String(asRecord(asArray(r.content)[0]).text),
          ) as Rec;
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
            (
              await callStdioTool(3, "kb_search", {
                kbId,
                query: "authentication",
              })
            ).results,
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
      },
    );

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

    test(
      "API and worker initialize one owner when starting against the same empty PostgreSQL database",
      { timeout: 30_000 },
      async () => {
        const dir = harness.tmpDir("okfkb-e2e-startup-");
        const url = await harness.database();
        const port = reservePort();
        const workerPort = reservePort();
        const api = harness.spawnServer(dir, url, "api", DEV_KEY, port);
        const worker = harness.spawnServer(
          dir,
          url,
          "worker",
          DEV_KEY,
          undefined,
          {
            WORKER_HEALTH_PORT: String(workerPort),
          },
        );
        const endpoint = `http://127.0.0.1:${port}`;
        await Promise.all([
          waitForHttp(`${endpoint}/health/ready`),
          waitForHttp(`http://127.0.0.1:${workerPort}/health/ready`),
        ]);
        const workspace = await createClient(endpoint, { token: DEV_KEY }).get(
          WS,
        );
        expect(recs(workspace.members).map((member) => member.role)).toEqual([
          "owner",
        ]);
        await Promise.all([stopProcess(worker), stopProcess(api)]);
      },
    );

    test(
      "split SERVER_ROLE=api + SERVER_ROLE=worker two-process compile handoff",
      { timeout: 30_000 },
      async () => {
        const splitDir = path.join(harness.tmpDir("okfkb-e2e-split-"), "data");
        const apiPort = reservePort(),
          apiUrl = `http://127.0.0.1:${apiPort}`;
        const databaseUrl = await harness.database();
        const apiProc = harness.spawnServer(
          splitDir,
          databaseUrl,
          "api",
          DEV_KEY,
          apiPort,
        );
        await waitForHttp(`${apiUrl}/health/ready`);

        const sApi = createClient(apiUrl, { token: DEV_KEY });
        expect((await createClient(apiUrl).get("/health/ready")).role).toBe(
          "api",
        );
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
        expect(
          asRecord((await sApi.get(`/api/v1/jobs/${jobId}`)).job).status,
        ).toBe("pending");

        const workerProc = harness.spawnServer(
          splitDir,
          databaseUrl,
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
      },
    );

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
        p1Logs.find(
          (e) => e.action === "kb.create" && e.resourceId === firstKbId,
        )?.traceId,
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
        entries
          .filter((e) => e.event === "span")
          .map((e) => String(e.spanName)),
      );
      for (const s of ["kb.compile", "kb.search", "kb.read"])
        expect(spans.has(s)).toBe(true);

      const badCfg = Bun.spawnSync(["bun", "run", "src/migrate.ts"], {
        cwd: SERVER_DIR,
        env: cleanEnv({ DATABASE_URL: "" }),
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
        {
          email: "e2e-editor@okf-kb.local",
          name: "E2E Editor",
          role: "editor",
        },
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
        logs.find(
          (e) => e.action === "member.remove" && e.resourceId === memId,
        ),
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
        (await api.mcpTool("kb_search", { query: "authentication" }, q))
          .results,
      );
      expect(sHits.length).toBeGreaterThan(0);
      for (const h of sHits) expect(h.kbId).toBe(kbId);

      const hdrRead = await api.mcpTool(
        "kb_read",
        {
          page: topHitPage,
          sections: [topHitSection],
          includeProvenance: true,
        },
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

    test(
      "scenario automated review follows a GitLab sync and never publishes a proposed change",
      { timeout: 30_000 },
      async () => {
        let head = "r17",
          hours = 24;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const url = new URL(req.url);
            const p = url.pathname;
            if (p.endsWith("/branches/main"))
              return Response.json({ commit: { id: head } });
            if (p.endsWith("/tree"))
              return Response.json([
                {
                  id: "blob-" + head,
                  name: "window.md",
                  path: "docs/window.md",
                  type: "blob",
                },
              ]);
            if (p.includes("/files/") && p.endsWith("/raw"))
              return new Response(
                `# 签收扫描规则\n\n## 验收截止\n\n异店退件在到仓签收之后 ${hours} 小时内完成验收。`,
              );
            return Response.json({ id: 901, default_branch: "main" });
          },
        });
        try {
          const id = await api.createKb({
            name: "逆向履约",
            mode: "hybrid",
            language: "zh-CN",
          });
          const post = (suffix: string, payload: Rec, code = 200) =>
            api.post(kb(id, suffix), payload, code);
          const connection = asRecord(
            (
              await post(
                "/sync-connections",
                {
                  type: "gitlab",
                  name: "仓库口径",
                  config: {
                    baseUrl: `http://127.0.0.1:${up.port}`,
                    projectId: "901",
                    token: "mock-local",
                    branch: "main",
                  },
                  autoCompile: true,
                },
                201,
              )
            ).connection,
          );
          const sync = async (shouldCompile = true) => {
            const { compileJobId } = asRecord(
              (
                await post(`/sync-connections/${connection.id}/run`, {
                  syncMode: "full",
                })
              ).syncRun,
            );
            if (!shouldCompile) {
              expect(compileJobId).toBeNull();
              return;
            }
            expect(typeof compileJobId).toBe("string");
            const proc = await runCliAsync(
              [
                "compile",
                "status",
                String(compileJobId),
                "--wait",
                "--interval",
                "150",
                "--json",
              ],
              rootTmpDir,
              cleanEnv({
                OKFKB_CONFIG_DIR: cliConfigDir,
                OKFKB_SERVER_URL: baseUrl,
                OKFKB_API_KEY: DEV_KEY,
              }),
            );
            expect(proc.exitCode).toBe(0);
          };
          await sync();
          const domain = String(
            asRecord(
              (
                await post("/domains", {
                  title: "逆向配送",
                  owner: "履约组",
                  body: "仓库签收与验收",
                })
              ).page,
            ).path,
          );
          await post("/pages/verify", { page: domain, publish: true });
          const generated = recs((await api.get(kb(id, "/pages"))).pages).find(
            (p) => p.path !== "wiki/quickstart.md",
          )!;
          const synced = recs((await api.get(kb(id, "/sources"))).sources)[0]!;
          await api.putPage(
            id,
            "wiki/sources/imported.md",
            `---\ntitle: 入库接口\ntype: source-summary\nstatus: stable\nsources:\n  - resource: doc://${synced.id}\n---\n\n## 接口\n\n按仓库批次记录入库。`,
          );
          const checked = await post("/claims/check-diff", {
            repository: `gitlab://127.0.0.1:${up.port}/901`,
            changedFiles: [{ path: "docs/window.md" }],
          });
          expect(recs(checked.affectedPages).map((p) => p.path)).toContain(
            "wiki/sources/imported.md",
          );
          const extra = await api.uploadSource(
            id,
            "补充说明.md",
            "客户交接单保留 90 天。",
          );
          const manual = "交接单留档 90 天";
          await post("/pages/claims", {
            path: generated.path,
            operations: [
              {
                op: "add",
                statement: manual,
                evidence: [{ resource: "doc://" + extra }],
              },
            ],
          });
          const draft = asRecord(
            (
              await post("/scenarios/compile", {
                query: "异店退件",
                domain,
                title: "跨门店代收",
                autoUpdate: true,
              })
            ).draft,
          );
          const page = String(
            asRecord((await post("/scenarios", draft)).page).path,
          );
          await post("/pages/verify", { page, publish: true });
          const get = async () =>
            recs((await api.get(kb(id, "/scenarios"))).items)[0]!;
          const before = await get();
          expect(before.state).toBe("ready");
          const linked = recs(before.evidence).filter(
            (e) => e.sourceId === synced.id,
          );
          expect(linked).toHaveLength(1);
          expect(
            new Set(recs(linked[0]?.citations).map((c) => c.page)).size,
          ).toBe(2);
          expect(recs(before.evidence)[0]).toMatchObject({
            state: "current",
            revision: "r17",
          });
          const original = asRecord(
            (await api.getPage(id, page)).page,
          ).markdown;
          head = "r18";
          hours = 48;
          await sync();
          const after = await get();
          expect(after.state).toBe("review");
          expect(recs(after.evidence)[0]).toMatchObject({
            revision: "r17",
            currentRevision: "r18",
            state: "changed",
          });
          const proposals = async () =>
            recs((await api.get(kb(id, "/proposals?status=open"))).items);
          const revisions = await proposals();
          expect(revisions).toHaveLength(1);
          expect(revisions[0]).toMatchObject({
            path: page,
            proposerKind: "system",
            status: "open",
          });
          expect(revisions[0]?.proposedMarkdown).toContain("48 小时");
          expect(asRecord((await api.getPage(id, page)).page).markdown).toBe(
            original,
          );
          await sync(false);
          expect(await proposals()).toHaveLength(1);
          await post("/proposals/" + revisions[0]!.id + "/approve", {});
          expect((await get()).state).toBe("review");
          const statements = recs((await api.get(kb(id, "/claims"))).pages)
            .flatMap((p) => recs(p.claims))
            .map((c) => c.statement);
          expect(statements).toContain(manual);
          expect(statements).toContain(expect.stringContaining("48 小时"));
          expect(statements).not.toContain(expect.stringContaining("24 小时"));
          await post("/pages/verify", { page });
          expect((await get()).state).toBe("ready");
          expect(recs((await get()).evidence)[0]).toMatchObject({
            state: "current",
            revision: "r18",
          });
        } finally {
          up.stop(true);
        }
      },
    );

    test(
      "pluggable external sync (GitHub + GitLab + Feishu) -> auto OKF v0.3 compile -> canonical external sources",
      { timeout: 45_000 },
      async () => {
        const up = startMockUpstream();
        try {
          const origin = `http://127.0.0.1:${up.port}`;
          const pList = recs(
            (await api.get("/api/v1/connectors/plugins")).plugins,
          );
          expect(pList.map((p) => String(p.id)).sort()).toEqual([
            "feishu",
            "github",
            "gitlab",
            "lark",
            "web-crawl",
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
          ).toHaveLength(5);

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
            recs(br.items).some(
              (b) => b.kind === "branch" && b.name === "main",
            ),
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
              ..."--project-id 9001 --branch main --path docs/ --token".split(
                " ",
              ),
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

          const scopedKb = await api.createKb({
            name: "Selected Feishu pages",
            mode: "docs",
          });
          const scoped = await cliAsyncJson([
            "sync",
            "add",
            "feishu",
            "--name",
            "Selected",
            "--base-url",
            origin,
            "--space-id",
            "spc_scope",
            "--wiki-node",
            "nod_kyc_01",
            "--app-id",
            "cli_mock_app",
            "--app-secret",
            secrets.fs,
            "--no-auto-compile",
            "--kb",
            scopedKb,
            "--json",
          ]);
          const selection = asRecord(scoped.json.connection);
          expect(asRecord(selection.configSummary).wikiNodeTokens).toEqual([
            "nod_kyc_01",
          ]);
          const endpoint = kb(scopedKb, `/sync-connections/${selection.id}`);
          expect(
            recs((await api.post(endpoint + "/browse", {})).items),
          ).toHaveLength(2);
          const first = await api.post(endpoint + "/run", {});
          expect(asRecord(first.syncRun).itemsAdded).toBe(1);
          const selected = recs(
            (await api.get(kb(scopedKb, "/sources"))).sources,
          );
          expect(selected.map((x) => x.uri)).toEqual([
            "feishu://spc_scope/nod_kyc_01",
          ]);
          await api.patch(endpoint, { config: { wikiNodeTokens: [] } });
          const second = await api.post(endpoint + "/run", {});
          expect(asRecord(second.syncRun).itemsAdded).toBe(1);

          const listR = await syncJson("list");
          for (const s of Object.values(secrets))
            expect(listR.raw).not.toContain(s);
          expect(asArray(listR.json.connections)).toHaveLength(3);

          for (const id of [fsId, ghId, glId]) {
            expect((await syncJson("test", id)).json.ok).toBe(true);
            const sr = asRecord(
              (await syncJson("run", id, "--wait")).json.syncRun,
            );
            expect(sr.status).toBe("success");
            expect(Number(sr.itemsAdded)).toBe(1);
            expect(typeof sr.compileJobId).toBe("string");
          }

          const pages = recs((await api.get(kb(syncKbId, "/pages"))).pages);
          expect(
            pages.filter((page) => page.path !== "wiki/quickstart.md"),
          ).toHaveLength(3);
          expect(
            pages.every((page) => String(page.path).startsWith("wiki/")),
          ).toBe(true);
          const rootIndex = String(
            asRecord((await api.getPage(syncKbId, "index.md")).page).markdown,
          );
          for (const page of pages)
            expect(decodeURIComponent(rootIndex)).toContain(String(page.path));
          const remote = recs(
            (await api.get(kb(syncKbId, "/sources"))).sources,
          ).find((x) => x.type === "feishu")!;
          await api.go(
            "POST",
            kb(syncKbId, `/sources/${remote.id}/sync`),
            400,
            {},
          );
          const full = await cliAsyncJson([
            "source",
            "read",
            String(remote.id),
            "--kb",
            syncKbId,
            "--json",
          ]);
          expect(full.json.markdown).toContain("风控复核流程");
          expect(asRecord(full.json.source).status).toBe("ready");
          const expText = recs(
            (await api.get(kb(syncKbId, "/export/okf"))).files,
          )
            .map((f) => String(f.content))
            .join("\n");
          expect(expText).toContain(
            `github://127.0.0.1:${up.port}/acme/payments-docs@main/docs/settlement.md`,
          );
          expect(expText).toContain(
            `gitlab://127.0.0.1:${up.port}/9001@main/docs/fraud-rules.md`,
          );
          expect(expText).toContain("feishu://spc_ops_01/nod_kyc_01");

          for (const q of [
            "Clearing Window",
            "Velocity Limits",
            "风控复核流程",
          ])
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
          const syncPath = kb(syncKbId, `/sync-connections/${glId}`);
          const failures = async () =>
            asRecord(
              recs((await api.get(`${WS}/overview`)).kbs).find(
                (k) => k.id === syncKbId,
              )?.stats,
            ).failedConnectionCount;
          await api.patch(syncPath, { config: { projectId: "missing" } });
          expect(
            (await api.req(syncPath + "/run", { method: "POST", body: {} }))
              .status,
          ).toBeGreaterThanOrEqual(400);
          expect(await failures()).toBe(1);
          await api.patch(syncPath, { config: { projectId: "9001" } });
          await api.post(syncPath + "/run", {});
          expect(await failures()).toBe(0);
          for (const id of [ghId, glId, fsId])
            expect(
              (await cliAsync(["sync", "delete", id, "--kb", syncKbId]))
                .exitCode,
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
      },
    );

    test("incomplete remote listings never delete sources or advance the prior complete cursor, then reconcile at the same head", async () => {
      let head = "initial",
        truncated = false,
        names = ["start", "billing", "manual"];
      const up = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          if (path.endsWith("/commits/main"))
            return Response.json({ sha: head });
          if (path.includes("/compare/")) return Response.json({});
          if (path.includes("/git/trees/"))
            return Response.json({
              truncated,
              tree: names.map((name) => ({
                type: "blob",
                sha: "rev-" + name,
                path: name + ".md",
              })),
            });
          if (path.includes("/contents/"))
            return new Response(
              "# " +
                path.split("/").at(-1) +
                "\n\n## Checklist\n\nCheck the records.",
            );
          return Response.json({ name: "manual", default_branch: "main" });
        },
      });
      try {
        const kbId = await api.createKb({
          name: "Reconciliation",
          mode: "docs",
        });
        const connections = kb(kbId, "/sync-connections");
        const added = await api.post(
          connections,
          {
            name: "Handbook",
            type: "github",
            config: {
              baseUrl: `http://127.0.0.1:${up.port}`,
              token: "mock-local",
              owner: "team",
              repo: "manual",
              branch: "main",
            },
            autoCompile: false,
            syncDeletions: true,
          },
          201,
        );
        const run = async () =>
          asRecord(
            (
              await api.post(
                `${connections}/${asRecord(added.connection).id}/run`,
                { syncMode: "incremental" },
              )
            ).syncRun,
          );
        expect((await run()).itemsAdded).toBe(3);
        head = "updated";
        names = ["start"];
        truncated = true;
        const partial = await run();
        expect([partial.status, partial.itemsDeleted]).toEqual(["partial", 0]);
        expect(
          recs((await api.get(kb(kbId, "/sources"))).sources),
        ).toHaveLength(3);
        const conn = recs((await api.get(connections)).connections)[0];
        expect(asRecord(conn?.lastSyncCursor).commitSha).toBe("initial");
        names.push("billing");
        truncated = false;
        const recovered = await run();
        expect([recovered.syncMode, recovered.itemsDeleted]).toEqual([
          "full",
          1,
        ]);
        expect(
          recs((await api.get(kb(kbId, "/sources"))).sources),
        ).toHaveLength(2);
      } finally {
        up.stop(true);
      }
    });

    test("Feishu sync reaches a node beyond the first 200 and distinguishes a missing inventory from an explicit empty list", async () => {
      const nodes = Array.from({ length: 205 }, (_, i) => ({
        node_token: "node" + i,
        obj_token: "doc" + i,
        obj_type: "docx",
        title: "Notice " + i,
        obj_edit_time: "100",
      }));
      let listing = "valid";
      const up = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          const ok = (data: Rec) => Response.json({ code: 0, data });
          if (url.pathname.endsWith("/blocks"))
            return ok({
              items: [
                {
                  block_id: "b1",
                  block_type: 2,
                  text: {
                    elements: [
                      { text_run: { content: "Enrollment procedure" } },
                    ],
                  },
                },
              ],
              has_more: false,
            });
          if (!url.pathname.endsWith("/nodes"))
            return ok({ space: { space_id: "notices", name: "Notices" } });
          if (listing === "missing") return ok({});
          if (listing === "empty") return ok({ items: [], has_more: false });
          const page = Number(url.searchParams.get("page_token") ?? 0);
          return ok({
            items: nodes.slice(page * 50, (page + 1) * 50),
            has_more: page < 4,
            page_token: String(page + 1),
          });
        },
      });
      try {
        const kbId = await api.createKb({
          name: "Feishu notices",
          mode: "docs",
        });
        const path = kb(kbId, "/sync-connections");
        const { connection } = await api.post(
          path,
          {
            type: "feishu",
            name: "Handbook",
            config: {
              baseUrl: `http://127.0.0.1:${up.port}`,
              spaceId: "notices",
              wikiNodeTokens: ["node204"],
              accessToken: "mock-only",
            },
            syncMode: "incremental",
            autoCompile: false,
            syncDeletions: true,
          },
          201,
        );
        const run = `${path}/${asRecord(connection).id}/run`;
        const getSources = async () =>
          recs((await api.get(kb(kbId, "/sources"))).sources);
        expect(asRecord((await api.post(run, {})).syncRun).itemsAdded).toBe(1);
        const [initial] = await getSources();
        expect(initial?.uri).toBe("feishu://notices/node204");
        listing = "missing";
        await api.post(run, {}, 502);
        expect((await getSources())[0]?.id).toBe(initial?.id);
        listing = "valid";
        await api.del(kb(kbId, `/sources/${initial?.id}`));
        await api.post(run, {});
        expect(await getSources()).toHaveLength(0);
        await api.post(run, { syncMode: "full" });
        expect((await getSources())[0]?.contentHash).toBe(initial?.contentHash);
        expect(recs((await api.get(path)).connections)[0]?.syncMode).toBe(
          "incremental",
        );
        listing = "empty";
        expect(asRecord((await api.post(run, {})).syncRun).itemsDeleted).toBe(
          1,
        );
        expect(await getSources()).toHaveLength(0);
      } finally {
        up.stop(true);
      }
    });

    test(
      "auto-provisioning E2E: CLI GitHub provision, concurrent idempotency, RBAC & MCP denial, MCP GitLab & REST Feishu provision, and signed webhook update",
      { timeout: 60_000 },
      async () => {
        const ghState: MockGitHubState = {
          sha: "abc123def456",
          blobSha: "blob-settlement-1",
          markdown:
            "# Cross-Border Settlement\n\n## Clearing Window\n\nCross-border clearing batches settle every T+1 business day with idempotent ledger entries.\n",
        };
        let releaseConcurrentGate = () => {};
        const concurrentGate = new Promise<void>((resolve) => {
          releaseConcurrentGate = resolve;
        });
        const feishuAuthPayloads: Rec[] = [];
        const up = startMockUpstream({
          github: ghState,
          concurrentGate,
          onFeishuAuth: (payload) => {
            feishuAuthPayloads.push(payload);
          },
        });
        try {
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const totalKbs = async () =>
            Number(
              asRecord(
                (await api.get(`${WS}/kbs?page=1&pageSize=1`)).pagination,
              ).total,
            );
          const waitOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await api.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(150);
            }
            return op;
          };
          const waitMcpOp = async (opId: string, q: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await api.mcpTool(
                    "kb_sync_provision_status",
                    { operationId: opId },
                    q,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(150);
            }
            return op;
          };

          const webhookSecret = "whsec_e2e_wave1_github_secret";
          const ghToken = "ghp_wave1_e2e_secret_1";
          const kbCountBeforeGh = await totalKbs();
          const { raw: ghRaw, json: ghRes } = await cliAsyncJson([
            "sync",
            "provision",
            "github",
            "--workspace",
            "ws-default",
            "--owner",
            "acme",
            "--repo",
            "payments-docs",
            "--branch",
            "main",
            "--path",
            "docs/",
            "--base-url",
            origin,
            "--token",
            ghToken,
            "--set",
            `webhookSecret=${webhookSecret}`,
            "--wait",
            "--interval",
            "150",
            "--json",
          ]);
          expect(ghRaw).not.toContain(ghToken);
          expect(ghRaw).not.toContain(webhookSecret);
          expect(ghRes.deduplicated).toBe(false);

          const ghOp = asRecord(ghRes.operation);
          const ghKb = asRecord(ghRes.kb);
          const ghConn = asRecord(ghRes.connection);
          const ghKbId = String(ghKb.id);
          const ghConnId = String(ghConn.id);
          const ghOpId = String(ghOp.id);
          expect(ghKbId).not.toBe("");
          expect(ghConnId).not.toBe("");
          expect(ghOp.status).toBe("completed");
          expect(ghOp.reusedKb).toBe(false);
          expect(ghOp.reusedConnection).toBe(false);
          expect(ghOp.connectorType).toBe("github");
          const ghStages = asRecord(ghOp.stages);
          expect(asRecord(ghStages.sync).status).toBe("completed");
          expect(asRecord(ghStages.compile).status).toBe("completed");
          expect(asRecord(ghStages.scenarios).status).toBe("completed");
          expect(String(ghOp.evaluatedRevisionSha ?? "")).not.toBe("");
          expect(Number(ghOp.generatedDomainCount)).toBeGreaterThanOrEqual(1);
          expect(Number(ghOp.generatedScenarioCount)).toBeGreaterThanOrEqual(1);
          expect(asRecord(ghConn.configSummary).hasWebhookSecret).toBe(true);
          expect(await totalKbs()).toBe(kbCountBeforeGh + 1);

          const ghCompiledPaths = new Set(
            recs((await api.get(kb(ghKbId, "/pages"))).pages).map((p) =>
              String(p.path),
            ),
          );
          const ghScenarios = await api.get(kb(ghKbId, "/scenarios"));
          const ghDomains = recs(ghScenarios.domains);
          const ghItems = recs(ghScenarios.items);
          expect(ghDomains.length).toBeGreaterThanOrEqual(1);
          expect(ghItems.length).toBeGreaterThanOrEqual(1);
          const ghDomainPaths = new Set(ghDomains.map((d) => String(d.path)));
          expect(ghDomainPaths.has(String(ghItems[0]!.domainPath))).toBe(true);
          const ghSteps = recs(ghItems[0]!.steps);
          expect(ghSteps.length).toBeGreaterThanOrEqual(1);
          expect(
            ghSteps.every((step) => ghCompiledPaths.has(String(step.page))),
          ).toBe(true);

          const opsByKb = recs(
            (
              await cliAsyncJson([
                "sync",
                "operations",
                "--workspace",
                "ws-default",
                "--kb",
                ghKbId,
                "--json",
              ])
            ).json.operations,
          );
          expect(
            opsByKb.some(
              (o) =>
                o.id === ghOpId &&
                o.kbId === ghKbId &&
                o.connectionId === ghConnId &&
                o.status === "completed",
            ),
          ).toBe(true);
          const opById = asRecord(
            (
              await cliAsyncJson([
                "sync",
                "operations",
                "--workspace",
                "ws-default",
                "--op",
                ghOpId,
                "--json",
              ])
            ).json.operation,
          );
          expect(opById.id).toBe(ghOpId);
          expect(opById.status).toBe("completed");
          expect(opById.evaluatedRevisionSha).toBe(ghOp.evaluatedRevisionSha);

          const kbCountBeforeConc = await totalKbs();
          const [concA, concB] = await Promise.all([
            api.req(`${WS}/sync/provision`, {
              method: "POST",
              body: {
                type: "github",
                name: "Acme Payments Rotated A",
                config: {
                  baseUrl: origin,
                  owner: "acme",
                  repo: "payments-docs",
                  branch: "main",
                  pathPrefixes: ["docs"],
                  token: "ghp_rotated_token_alpha",
                },
              },
            }),
            api.req(`${WS}/sync/provision`, {
              method: "POST",
              body: {
                type: "github",
                name: "Acme Payments Rotated B",
                config: {
                  baseUrl: origin,
                  owner: "acme",
                  repo: "payments-docs",
                  branch: "main",
                  pathPrefixes: ["docs/"],
                  token: "ghp_rotated_token_beta",
                },
              },
            }),
          ]);
          const concOps: Rec[] = [];
          for (const res of [concA, concB]) {
            expect([200, 202]).toContain(res.status);
            const body = asRecord(res.json);
            expect(res.status).toBe(body.deduplicated ? 200 : 202);
            expect(String(asRecord(body.kb).id)).toBe(ghKbId);
            expect(String(asRecord(body.connection).id)).toBe(ghConnId);
            expect(
              asRecord(asRecord(body.connection).configSummary)
                .hasWebhookSecret,
            ).toBe(true);
            concOps.push(asRecord(body.operation));
          }
          expect(
            concOps.some(
              (o) => o.reusedKb === true && o.reusedConnection === true,
            ),
          ).toBe(true);
          for (const opId of new Set(concOps.map((o) => String(o.id)))) {
            const done = await waitOp(opId);
            expect(done.status).toBe("completed");
          }
          expect(await totalKbs()).toBe(kbCountBeforeConc);
          expect(
            recs((await api.get(kb(ghKbId, "/sync-connections"))).connections),
          ).toHaveLength(1);

          const kbCountBeforeTrueConc = await totalKbs();
          const trueConcReqA = api.req(`${WS}/sync/provision`, {
            method: "POST",
            body: {
              type: "github",
              name: "Acme Concurrent Docs A",
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "concurrent-docs",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_concurrent_dedup_a",
              },
            },
          });
          const trueConcReqB = api.req(`${WS}/sync/provision`, {
            method: "POST",
            body: {
              type: "github",
              name: "Acme Concurrent Docs B",
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "concurrent-docs",
                branch: "main",
                pathPrefixes: ["docs/"],
                token: "ghp_concurrent_dedup_b",
              },
            },
          });
          await Promise.race([trueConcReqA, trueConcReqB]).finally(
            releaseConcurrentGate,
          );
          const trueConcResults = await Promise.all([
            trueConcReqA,
            trueConcReqB,
          ]);
          expect(
            trueConcResults.map((r) => r.status).sort((a, b) => a - b),
          ).toEqual([200, 202]);
          const dedupRes = trueConcResults.find((r) => r.status === 200)!;
          const leaderRes = trueConcResults.find((r) => r.status === 202)!;
          const dedupBody = asRecord(dedupRes.json);
          const leaderBody = asRecord(leaderRes.json);
          expect(dedupBody.deduplicated).toBe(true);
          expect(leaderBody.deduplicated).toBe(false);
          const trueConcKbId = String(asRecord(leaderBody.kb).id);
          const trueConcConnId = String(asRecord(leaderBody.connection).id);
          const trueConcOpId = String(asRecord(leaderBody.operation).id);
          expect(String(asRecord(dedupBody.kb).id)).toBe(trueConcKbId);
          expect(String(asRecord(dedupBody.connection).id)).toBe(
            trueConcConnId,
          );
          expect(String(asRecord(dedupBody.operation).id)).toBe(trueConcOpId);
          expect((await waitOp(trueConcOpId)).status).toBe("completed");
          expect(await totalKbs()).toBe(kbCountBeforeTrueConc + 1);
          expect(
            recs(
              (await api.get(kb(trueConcKbId, "/sync-connections")))
                .connections,
            ),
          ).toHaveLength(1);
          expect(
            recs(
              (
                await api.get(
                  `${WS}/sync/operations?connectionId=${encodeURIComponent(trueConcConnId)}&page=1&pageSize=20`,
                )
              ).operations,
            ),
          ).toHaveLength(1);

          const repoScopeConflict = await api.patch(
            kb(ghKbId, `/sync-connections/${ghConnId}`),
            { config: { repo: "other-docs" } },
            409,
          );
          expect(asRecord(repoScopeConflict.error).code).toBe("conflict");
          const branchScopeConflict = await api.patch(
            kb(ghKbId, `/sync-connections/${ghConnId}`),
            { config: { branch: "release/v1" } },
            409,
          );
          expect(asRecord(branchScopeConflict.error).code).toBe("conflict");

          const kbCountBeforeDeny = await totalKbs();
          const syncOnlyKey = await api.createKey({
            name: "E2E Sync Manage Only Key",
            role: "editor",
            scopes: ["sync:manage"],
          });
          const syncOnlyClient = createClient(baseUrl, {
            token: syncOnlyKey.secretKey,
          });
          await syncOnlyClient.post(
            `${WS}/sync/provision`,
            {
              type: "gitlab",
              config: {
                baseUrl: origin,
                projectId: "9001",
                branch: "main",
                token: "glpat_denied_default",
              },
            },
            403,
          );
          await syncOnlyClient.post(
            `${WS}/sync/provision`,
            {
              type: "gitlab",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                projectId: "9001",
                branch: "main",
                token: "glpat_denied_nocreate",
              },
            },
            403,
          );
          await syncOnlyClient.post(
            kb(ghKbId, "/sync-connections"),
            {
              name: "Denied AutoCompile Conn",
              type: "gitlab",
              autoCompile: true,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                projectId: "9001",
                branch: "main",
                token: "glpat_denied_autocompile",
              },
            },
            403,
          );
          await syncOnlyClient.post(
            kb(ghKbId, "/sync-connections"),
            {
              name: "Denied AutoScenarios Conn",
              type: "gitlab",
              autoCompile: false,
              autoGenerateScenarios: true,
              config: {
                baseUrl: origin,
                projectId: "9001",
                branch: "main",
                token: "glpat_denied_autoscenarios",
              },
            },
            403,
          );
          const manualSyncConn = asRecord(
            (
              await syncOnlyClient.post(
                kb(ghKbId, "/sync-connections"),
                {
                  name: "Allowed Manual Sync Conn",
                  type: "gitlab",
                  autoCompile: false,
                  autoGenerateScenarios: false,
                  config: {
                    baseUrl: origin,
                    projectId: "9001",
                    branch: "main",
                    token: "glpat_allowed_manual",
                  },
                },
                201,
              )
            ).connection,
          );
          const manualSyncConnId = String(manualSyncConn.id);
          await syncOnlyClient.patch(
            kb(ghKbId, `/sync-connections/${manualSyncConnId}`),
            { autoGenerateScenarios: true },
            403,
          );
          await syncOnlyClient.patch(
            kb(ghKbId, `/sync-connections/${manualSyncConnId}`),
            { autoCompile: true },
            403,
          );
          await syncOnlyClient.patch(
            kb(ghKbId, `/sync-connections/${ghConnId}`),
            { syncSchedule: "every:6h" },
            403,
          );
          await syncOnlyClient.patch(
            kb(ghKbId, `/sync-connections/${ghConnId}`),
            { syncDeletions: true },
            403,
          );
          const statusErrorPatch = await api.patch(
            kb(ghKbId, `/sync-connections/${ghConnId}`),
            { status: "error" },
            400,
          );
          expect(asRecord(statusErrorPatch.error).code).toBe(
            "validation_error",
          );
          await syncOnlyClient.post(
            kb(ghKbId, `/sync-connections/${ghConnId}/run`),
            { trigger: "schedule" },
            403,
          );
          const ghConnsAfterDenied = recs(
            (await api.get(kb(ghKbId, "/sync-connections"))).connections,
          );
          const ghConnAfterDenied = ghConnsAfterDenied.find(
            (c) => c.id === ghConnId,
          );
          expect(ghConnAfterDenied?.syncSchedule).toBeNull();
          expect(ghConnAfterDenied?.syncDeletions).toBe(false);
          expect(ghConnAfterDenied?.status).toBe("active");
          await syncOnlyClient.del(
            kb(ghKbId, `/sync-connections/${manualSyncConnId}`),
          );
          await api.del(`${WS}/api-keys/${syncOnlyKey.id}`);

          const scopedMcpRes = await api.mcp(
            "tools/call",
            {
              name: "kb_sync_provision",
              arguments: {
                type: "gitlab",
                config: {
                  baseUrl: origin,
                  projectId: "9001",
                  branch: "main",
                  token: "glpat_scoped_denied",
                },
              },
            },
            `?kbId=${encodeURIComponent(ghKbId)}&profile=full`,
          );
          expect(scopedMcpRes.status).toBe(200);
          const scopedResult = asRecord(scopedMcpRes.json?.result);
          expect(scopedResult.isError).toBe(true);
          const scopedErr = JSON.parse(
            String(asRecord(asArray(scopedResult.content)[0]).text),
          ) as Rec;
          expect(scopedErr.status).toBe(403);
          expect(await totalKbs()).toBe(kbCountBeforeDeny);

          const glProv = await api.mcpTool(
            "kb_sync_provision",
            {
              type: "gitlab",
              config: {
                baseUrl: origin,
                projectId: "9001",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "glpat_wave1_mcp_e2e",
              },
            },
            "?workspaceId=ws-default&profile=full",
          );
          expect(glProv.deduplicated).toBe(false);
          const glInitOp = asRecord(glProv.operation);
          const glKbId = String(asRecord(glProv.kb).id);
          const glOpId = String(glInitOp.id);
          expect(glInitOp.reusedKb).toBe(false);
          expect(glInitOp.reusedConnection).toBe(false);
          expect(glInitOp.connectorType).toBe("gitlab");
          const glFinal = await waitMcpOp(
            glOpId,
            "?workspaceId=ws-default&profile=read",
          );
          expect(glFinal.status).toBe("completed");
          const glStages = asRecord(glFinal.stages);
          expect(asRecord(glStages.sync).status).toBe("completed");
          expect(asRecord(glStages.compile).status).toBe("completed");
          expect(asRecord(glStages.scenarios).status).toBe("completed");
          expect(String(glFinal.evaluatedRevisionSha ?? "")).not.toBe("");
          expect(Number(glFinal.generatedDomainCount)).toBeGreaterThanOrEqual(
            1,
          );
          expect(Number(glFinal.generatedScenarioCount)).toBeGreaterThanOrEqual(
            1,
          );
          const glOpsList = await api.mcpTool(
            "kb_sync_provision_status",
            { kbId: glKbId },
            "?workspaceId=ws-default&profile=agent",
          );
          expect(recs(glOpsList.operations).some((o) => o.id === glOpId)).toBe(
            true,
          );
          const glScenarios = await api.get(kb(glKbId, "/scenarios"));
          expect(recs(glScenarios.domains).length).toBeGreaterThanOrEqual(1);
          expect(recs(glScenarios.items).length).toBeGreaterThanOrEqual(1);
          expect(
            asArray((await api.search(glKbId, "Velocity Limits")).results)
              .length,
          ).toBeGreaterThan(0);

          const fsProv = await api.post(
            `${WS}/sync/provision`,
            {
              type: "feishu",
              config: {
                baseUrl: origin,
                spaceId: "spc_ops_01",
                appId: "cli_mock_app",
                appSecret: "feishu_wave1_rest_secret",
              },
            },
            202,
          );
          expect(fsProv.deduplicated).toBe(false);
          const fsInitOp = asRecord(fsProv.operation);
          const fsKbId = String(asRecord(fsProv.kb).id);
          const fsConnId = String(asRecord(fsProv.connection).id);
          const fsOpId = String(fsInitOp.id);
          expect(fsInitOp.reusedKb).toBe(false);
          expect(fsInitOp.reusedConnection).toBe(false);
          expect(fsInitOp.connectorType).toBe("feishu");
          const fsFinal = await waitOp(fsOpId);
          expect(fsFinal.status).toBe("completed");
          const fsStages = asRecord(fsFinal.stages);
          expect(asRecord(fsStages.sync).status).toBe("completed");
          expect(asRecord(fsStages.compile).status).toBe("completed");
          expect(asRecord(fsStages.scenarios).status).toBe("completed");
          expect(String(fsFinal.evaluatedRevisionSha ?? "")).not.toBe("");
          expect(Number(fsFinal.generatedDomainCount)).toBeGreaterThanOrEqual(
            1,
          );
          expect(Number(fsFinal.generatedScenarioCount)).toBeGreaterThanOrEqual(
            1,
          );
          const fsScenarios = await api.get(kb(fsKbId, "/scenarios"));
          expect(recs(fsScenarios.domains).length).toBeGreaterThanOrEqual(1);
          expect(recs(fsScenarios.items).length).toBeGreaterThanOrEqual(1);
          expect(
            asArray((await api.search(fsKbId, "风控复核流程")).results).length,
          ).toBeGreaterThan(0);

          const kbCountBeforeFsReprov = await totalKbs();
          const feishuAuthCountBefore = feishuAuthPayloads.length;
          const fsReprov = await api.post(
            `${WS}/sync/provision`,
            {
              type: "feishu",
              config: {
                baseUrl: origin,
                spaceId: "spc_ops_01",
              },
            },
            202,
          );
          expect(fsReprov.deduplicated).toBe(false);
          const fsReprovOp = asRecord(fsReprov.operation);
          const fsReprovConn = asRecord(fsReprov.connection);
          expect(String(asRecord(fsReprov.kb).id)).toBe(fsKbId);
          expect(String(fsReprovConn.id)).toBe(fsConnId);
          expect(asRecord(fsReprovConn.configSummary).hasAppSecret).toBe(true);
          expect(asRecord(fsReprovConn.configSummary).appId).toBe(
            "cli_mock_app",
          );
          expect(fsReprovOp.reusedKb).toBe(true);
          expect(fsReprovOp.reusedConnection).toBe(true);
          expect((await waitOp(String(fsReprovOp.id))).status).toBe(
            "completed",
          );
          expect(feishuAuthPayloads.length).toBeGreaterThan(
            feishuAuthCountBefore,
          );
          expect(feishuAuthPayloads.at(-1)).toEqual({
            app_id: "cli_mock_app",
            app_secret: "feishu_wave1_rest_secret",
          });
          expect(await totalKbs()).toBe(kbCountBeforeFsReprov);
          expect(
            recs((await api.get(kb(fsKbId, "/sync-connections"))).connections),
          ).toHaveLength(1);

          const kbCountBeforeHook = await totalKbs();
          const existingGhOpIds = new Set(
            recs(
              (
                await api.get(
                  `${WS}/sync/operations?connectionId=${encodeURIComponent(ghConnId)}&page=1&pageSize=50`,
                )
              ).operations,
            ).map((o) => String(o.id)),
          );
          ghState.sha = "def789ghi012";
          ghState.blobSha = "blob-settlement-2";
          ghState.markdown =
            "# Cross-Border Settlement\n\n## Clearing Window\n\nCross-border clearing batches settle every T+0 instant window with idempotent ledger entries.\n\n## Webhook Auto Reconcile\n\nSigned GitHub push webhooks automatically refresh sources, recompile wiki pages, and reconcile scenarios.\n";

          const hookPayload = JSON.stringify({
            ref: "refs/heads/main",
            after: ghState.sha,
            repository: { full_name: "acme/payments-docs" },
          });
          const hookSig = `sha256=${createHmac("sha256", webhookSecret).update(hookPayload).digest("hex")}`;
          const hookRes = await fetch(
            `${baseUrl}/api/v1/webhooks/sync/${encodeURIComponent(ghConnId)}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-GitHub-Event": "push",
                "X-Hub-Signature-256": hookSig,
              },
              body: hookPayload,
            },
          );
          expect(hookRes.status).toBe(202);
          const hookJson = asRecord(await hookRes.json());
          expect(hookJson.accepted).toBe(true);
          const hookSyncRun = asRecord(hookJson.syncRun);
          expect(hookSyncRun.trigger).toBe("webhook");
          expect(Number(hookSyncRun.itemsUpdated)).toBe(1);
          expect(typeof hookSyncRun.compileJobId).toBe("string");

          const ghOpsAfterHook = recs(
            (
              await api.get(
                `${WS}/sync/operations?connectionId=${encodeURIComponent(ghConnId)}&page=1&pageSize=50`,
              )
            ).operations,
          );
          const hookOpSummary = ghOpsAfterHook.find(
            (o) =>
              !existingGhOpIds.has(String(o.id)) &&
              o.syncRunId === hookSyncRun.id,
          );
          expect(hookOpSummary).toBeDefined();
          const hookOp = await waitOp(String(hookOpSummary!.id));
          expect(hookOp.status).toBe("completed");
          expect(hookOp.kbId).toBe(ghKbId);
          expect(hookOp.connectionId).toBe(ghConnId);
          expect(hookOp.reusedKb).toBe(true);
          expect(hookOp.reusedConnection).toBe(true);
          const hookStages = asRecord(hookOp.stages);
          expect(asRecord(hookStages.sync).status).toBe("completed");
          expect(asRecord(hookStages.compile).status).toBe("completed");
          expect(asRecord(hookStages.scenarios).status).toBe("completed");
          expect(String(hookOp.evaluatedRevisionSha ?? "")).not.toBe("");
          expect(hookOp.evaluatedRevisionSha).not.toBe(
            ghOp.evaluatedRevisionSha,
          );

          const ghSources = recs(
            (await api.get(kb(ghKbId, "/sources"))).sources,
          );
          const settlementSrc = ghSources.find((s) =>
            String(s.uri).includes("docs/settlement.md"),
          );
          expect(settlementSrc).toBeDefined();
          expect(asRecord(settlementSrc!.metadata).commitSha).toBe(ghState.sha);
          expect(
            asArray(
              (await api.search(ghKbId, "Webhook Auto Reconcile")).results,
            ).length,
          ).toBeGreaterThan(0);
          expect(await totalKbs()).toBe(kbCountBeforeHook);
          expect(
            recs((await api.get(kb(ghKbId, "/sync-connections"))).connections),
          ).toHaveLength(1);

          const ascOps = recs(
            (
              await api.get(
                `${WS}/sync/operations?page=1&pageSize=50&sortOrder=asc`,
              )
            ).operations,
          );
          const descOps = recs(
            (
              await api.get(
                `${WS}/sync/operations?page=1&pageSize=50&sortOrder=desc`,
              )
            ).operations,
          );
          expect(ascOps.length).toBeGreaterThanOrEqual(5);
          expect(ascOps.map((o) => String(o.id))).toEqual(
            [...descOps].reverse().map((o) => String(o.id)),
          );
          expect(
            String(ascOps[0]!.createdAt) < String(ascOps.at(-1)!.createdAt),
          ).toBe(true);
          expect(
            ascOps.every(
              (o, i) =>
                i === 0 ||
                String(ascOps[i - 1]!.createdAt) <= String(o.createdAt),
            ),
          ).toBe(true);
          expect(
            descOps.every(
              (o, i) =>
                i === 0 ||
                String(descOps[i - 1]!.createdAt) >= String(o.createdAt),
            ),
          ).toBe(true);
          const ghOpAscIdx = ascOps.findIndex((o) => o.id === ghOpId);
          const hookOpAscIdx = ascOps.findIndex(
            (o) => o.id === String(hookOp.id),
          );
          expect(ghOpAscIdx).toBeGreaterThanOrEqual(0);
          expect(ghOpAscIdx).toBeLessThan(hookOpAscIdx);
          const ghAscOps = recs(
            (
              await api.get(
                `${WS}/sync/operations?connectionId=${encodeURIComponent(ghConnId)}&page=1&pageSize=50&sortOrder=asc`,
              )
            ).operations,
          );
          expect(ghAscOps[0]!.id).toBe(ghOpId);
          expect(ghAscOps.at(-1)!.id).toBe(String(hookOp.id));
          expect(descOps[0]!.id).toBe(String(hookOp.id));

          expect(ghSources).toHaveLength(1);
          const existingSettlementId = String(settlementSrc!.id);
          const canonicalSettlementUri = `github://127.0.0.1:${up.port}/acme/payments-docs@main/docs/settlement.md`;
          expect(settlementSrc!.uri).toBe(canonicalSettlementUri);
          const kbCountBeforeMixedCase = await totalKbs();
          const mixedCaseProv = await api.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              config: {
                baseUrl: origin,
                owner: "Acme",
                repo: "Payments-Docs",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_mixed_case_reprov",
              },
            },
            202,
          );
          expect(mixedCaseProv.deduplicated).toBe(false);
          const mixedCaseOp = asRecord(mixedCaseProv.operation);
          expect(String(asRecord(mixedCaseProv.kb).id)).toBe(ghKbId);
          expect(String(asRecord(mixedCaseProv.connection).id)).toBe(ghConnId);
          expect(
            asRecord(asRecord(mixedCaseProv.connection).configSummary)
              .hasWebhookSecret,
          ).toBe(true);
          expect(mixedCaseOp.reusedKb).toBe(true);
          expect(mixedCaseOp.reusedConnection).toBe(true);
          const mixedCaseRun = asRecord(mixedCaseProv.syncRun);
          expect(Number(mixedCaseRun.itemsAdded)).toBe(0);
          expect(Number(mixedCaseRun.itemsUpdated)).toBe(0);
          expect(Number(mixedCaseRun.itemsSkipped)).toBe(1);
          expect((await waitOp(String(mixedCaseOp.id))).status).toBe(
            "completed",
          );
          const sourcesAfterMixedCase = recs(
            (await api.get(kb(ghKbId, "/sources"))).sources,
          );
          expect(sourcesAfterMixedCase).toHaveLength(1);
          expect(sourcesAfterMixedCase[0]!.id).toBe(existingSettlementId);
          expect(sourcesAfterMixedCase[0]!.uri).toBe(canonicalSettlementUri);
          expect(asRecord(sourcesAfterMixedCase[0]!.metadata).externalUri).toBe(
            canonicalSettlementUri,
          );
          expect(await totalKbs()).toBe(kbCountBeforeMixedCase);
          expect(
            recs((await api.get(kb(ghKbId, "/sync-connections"))).connections),
          ).toHaveLength(1);
        } finally {
          releaseConcurrentGate();
          up.stop(true);
        }
      },
    );

    test(
      "auto-provisioning P1-01 & P1-05: 5-repo concurrent fanout and multi-instance GitHub URI isolation",
      { timeout: 60_000 },
      async () => {
        const up = startMockUpstream();
        const sharedInstanceBMd =
          "# Shared Repo Instance B\n\n## Instance B Overview\n\nInstance B content served from secondary GitHub instance.\n";
        const up2 = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/shared-repo") {
              return Response.json({
                id: 202,
                name: "shared-repo",
                full_name: "acme/shared-repo",
                default_branch: "main",
                html_url: "https://ghe.example.local/acme/shared-repo",
              });
            }
            if (p === "/repos/acme/shared-repo/commits/main") {
              return Response.json({ sha: "shared-b-sha" });
            }
            if (p === "/repos/acme/shared-repo/git/trees/shared-b-sha") {
              return Response.json({
                sha: "shared-b-sha",
                truncated: false,
                tree: [
                  {
                    path: "docs/readme.md",
                    type: "blob",
                    sha: "blob-shared-b",
                    size: Buffer.byteLength(sharedInstanceBMd, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/shared-repo/contents/docs/readme.md") {
              return Response.json({
                path: "docs/readme.md",
                sha: "blob-shared-b",
                encoding: "base64",
                content: Buffer.from(sharedInstanceBMd, "utf8").toString(
                  "base64",
                ),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const origin = `http://127.0.0.1:${up.port}`;
          const origin2 = `http://127.0.0.1:${up2.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 30_000; Date.now() < end;) {
              op = asRecord(
                (
                  await api.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(150);
            }
            return op;
          };

          const fanoutStart = await Promise.all(
            [1, 2, 3, 4, 5].map((n) =>
              api.post(
                `${WS}/sync/provision`,
                {
                  type: "github",
                  name: `Fanout Repo ${n}`,
                  config: {
                    baseUrl: origin,
                    owner: "acme",
                    repo: `fanout-${n}`,
                    branch: "main",
                    pathPrefixes: ["docs"],
                    token: `ghp_fanout_token_${n}`,
                  },
                },
                202,
              ),
            ),
          );
          const fanoutKbIds = new Set(
            fanoutStart.map((r) => String(asRecord(r.kb).id)),
          );
          const fanoutConnIds = new Set(
            fanoutStart.map((r) => String(asRecord(r.connection).id)),
          );
          const fanoutOpIds = fanoutStart.map((r) => {
            expect(r.deduplicated).toBe(false);
            return String(asRecord(r.operation).id);
          });
          expect(fanoutKbIds.size).toBe(5);
          expect(fanoutConnIds.size).toBe(5);
          expect(new Set(fanoutOpIds).size).toBe(5);
          const fanoutDone = await Promise.all(fanoutOpIds.map(waitOp));
          for (const op of fanoutDone) {
            expect(op.status).toBe("completed");
            const stages = asRecord(op.stages);
            expect(asRecord(stages.sync).status).toBe("completed");
            expect(asRecord(stages.compile).status).toBe("completed");
            expect(asRecord(stages.scenarios).status).toBe("completed");
          }

          const sharedKbId = await api.createKb({
            name: "Multi-Instance GitHub KB",
            mode: "hybrid",
          });
          const provA = await api.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              kbId: sharedKbId,
              name: "Shared Repo Instance A",
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "shared-repo",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_shared_instance_a",
              },
            },
            202,
          );
          expect(provA.deduplicated).toBe(false);
          const connAId = String(asRecord(provA.connection).id);
          expect(
            (await waitOp(String(asRecord(provA.operation).id))).status,
          ).toBe("completed");

          const provB = await api.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              kbId: sharedKbId,
              name: "Shared Repo Instance B",
              config: {
                baseUrl: origin2,
                owner: "acme",
                repo: "shared-repo",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_shared_instance_b",
              },
            },
            202,
          );
          expect(provB.deduplicated).toBe(false);
          const connBId = String(asRecord(provB.connection).id);
          expect(connBId).not.toBe(connAId);
          expect(
            (await waitOp(String(asRecord(provB.operation).id))).status,
          ).toBe("completed");

          const sharedConns = recs(
            (await api.get(kb(sharedKbId, "/sync-connections"))).connections,
          );
          expect(sharedConns).toHaveLength(2);
          expect(sharedConns.map((c) => String(c.id)).sort()).toEqual(
            [connAId, connBId].sort(),
          );

          const uriA = `github://127.0.0.1:${up.port}/acme/shared-repo@main/docs/readme.md`;
          const uriB = `github://127.0.0.1:${up2.port}/acme/shared-repo@main/docs/readme.md`;
          const sharedSources = recs(
            (await api.get(kb(sharedKbId, "/sources"))).sources,
          );
          expect(sharedSources).toHaveLength(2);
          expect(sharedSources.map((s) => String(s.uri)).sort()).toEqual(
            [uriA, uriB].sort(),
          );
          const srcA = sharedSources.find((s) => s.uri === uriA)!;
          const srcB = sharedSources.find((s) => s.uri === uriB)!;
          expect(asRecord(srcA.metadata).externalConnectionId).toBe(connAId);
          expect(asRecord(srcB.metadata).externalConnectionId).toBe(connBId);
          const chunksA = recs(
            (await api.get(kb(sharedKbId, `/sources/${srcA.id}/chunks`)))
              .chunks,
          )
            .map((c) => String(c.content))
            .join("\n");
          const chunksB = recs(
            (await api.get(kb(sharedKbId, `/sources/${srcB.id}/chunks`)))
              .chunks,
          )
            .map((c) => String(c.content))
            .join("\n");
          expect(chunksA).toContain("Instance A content");
          expect(chunksA).not.toContain("Instance B content");
          expect(chunksB).toContain("Instance B content");
          expect(chunksB).not.toContain("Instance A content");
          expect(
            asArray(
              (await api.search(sharedKbId, "Instance A content")).results,
            ).length,
          ).toBeGreaterThan(0);
          expect(
            asArray(
              (await api.search(sharedKbId, "Instance B content")).results,
            ).length,
          ).toBeGreaterThan(0);
        } finally {
          up2.stop(true);
          up.stop(true);
        }
      },
    );

    test(
      "auto-provisioning P1-03 & P1-04: active-op manual sync 409 and durable webhook follow-up survival across transient fetch failure",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let commitFetchCount = 0;
        let releaseGate = () => {};
        const gate = new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
        let markGateEntered = () => {};
        const gateEntered = new Promise<void>((resolve) => {
          markGateEntered = resolve;
        });
        const v1Md =
          "# Follow-Up Policy\n\n## Initial Revision\n\nInitial version before webhook follow-up.\n";
        const v2Md =
          "# Follow-Up Policy\n\n## Recovered Webhook Update\n\nDurable pending_resync survived transient HTTP 500 and updated this policy.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const url = new URL(req.url);
            const p = url.pathname;
            if (p === "/repos/acme/followup-docs") {
              return Response.json({
                id: 301,
                name: "followup-docs",
                full_name: "acme/followup-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/followup-docs",
              });
            }
            if (p === "/repos/acme/followup-docs/commits/main") {
              commitFetchCount += 1;
              if (commitFetchCount === 1) {
                markGateEntered();
                await Promise.race([gate, Bun.sleep(15_000)]);
                return Response.json({ sha: "followup-sha-1" });
              }
              if (commitFetchCount === 2) {
                return new Response("Transient upstream error", {
                  status: 500,
                });
              }
              return Response.json({ sha: "followup-sha-2" });
            }
            if (p === "/repos/acme/followup-docs/git/trees/followup-sha-1") {
              return Response.json({
                sha: "followup-sha-1",
                truncated: false,
                tree: [
                  {
                    path: "docs/policy.md",
                    type: "blob",
                    sha: "blob-followup-1",
                    size: Buffer.byteLength(v1Md, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/followup-docs/git/trees/followup-sha-2") {
              return Response.json({
                sha: "followup-sha-2",
                truncated: false,
                tree: [
                  {
                    path: "docs/policy.md",
                    type: "blob",
                    sha: "blob-followup-2",
                    size: Buffer.byteLength(v2Md, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/followup-docs/contents/docs/policy.md") {
              const isV1 = url.searchParams.get("ref") === "followup-sha-1";
              const md = isV1 ? v1Md : v2Md;
              return Response.json({
                path: "docs/policy.md",
                sha: isV1 ? "blob-followup-1" : "blob-followup-2",
                encoding: "base64",
                content: Buffer.from(md, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-p103-p104-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const webhookSecret = "whsec_e2e_followup_secret";
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };

          const provPromise = bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "Follow-Up Gated Repo",
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "followup-docs",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_followup_token",
                webhookSecret,
              },
            },
            202,
          );
          await gateEntered;

          const activeOps = recs(
            (await bApi.get(`${WS}/sync/operations?page=1&pageSize=20`))
              .operations,
          );
          const initActiveOp = activeOps.find(
            (o) =>
              o.status === "syncing" &&
              String(o.sourceIdentityKey).includes("acme/followup-docs"),
          );
          expect(initActiveOp).toBeDefined();
          const initOpId = String(initActiveOp!.id);
          const fKbId = String(initActiveOp!.kbId);
          const fConnId = String(initActiveOp!.connectionId);

          const manualConflict = await bApi.post(
            kb(fKbId, `/sync-connections/${fConnId}/run`),
            {},
            409,
          );
          const conflictErr = asRecord(manualConflict.error);
          expect(conflictErr.code).toBe("conflict");
          const conflictDetails = asRecord(conflictErr.details);
          expect(conflictDetails.code).toBe("sync_in_progress");
          expect(conflictDetails.connectionId).toBe(fConnId);
          expect(conflictDetails.operationId).toBe(initOpId);
          expect(
            recs(
              (
                await bApi.get(
                  `${WS}/sync/operations?connectionId=${encodeURIComponent(fConnId)}&page=1&pageSize=20`,
                )
              ).operations,
            ).map((o) => String(o.id)),
          ).toEqual([initOpId]);

          const hookPayload = JSON.stringify({
            ref: "refs/heads/main",
            after: "followup-sha-2",
            repository: { full_name: "acme/followup-docs" },
          });
          const hookSig = `sha256=${createHmac("sha256", webhookSecret).update(hookPayload).digest("hex")}`;
          const hookRes = await fetch(
            `${b.baseUrl}/api/v1/webhooks/sync/${encodeURIComponent(fConnId)}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-GitHub-Event": "push",
                "X-Hub-Signature-256": hookSig,
              },
              body: hookPayload,
            },
          );
          expect(hookRes.status).toBe(202);
          const hookJson = asRecord(await hookRes.json());
          expect(hookJson.accepted).toBe(true);
          expect(hookJson.queuedFollowUp).toBe(true);
          expect(hookJson.operationId).toBe(initOpId);
          expect(hookJson.syncRun).toBeNull();
          expect(hookJson.compileJob).toBeNull();
          expect(
            (await b.runtime.db.getExternalSyncConnection(fKbId, fConnId))
              ?.pendingResync,
          ).toBe(true);

          releaseGate();
          const provRes = await provPromise;
          expect(String(asRecord(provRes.operation).id)).toBe(initOpId);
          expect((await waitBootOp(initOpId)).status).toBe("completed");

          let failedFollowUpOp: Rec | undefined;
          for (const end = Date.now() + 20_000; Date.now() < end;) {
            const ops = recs(
              (
                await bApi.get(
                  `${WS}/sync/operations?connectionId=${encodeURIComponent(fConnId)}&page=1&pageSize=20`,
                )
              ).operations,
            );
            failedFollowUpOp = ops.find(
              (o) => String(o.id) !== initOpId && o.status === "failed",
            );
            if (failedFollowUpOp) break;
            await Bun.sleep(100);
          }
          expect(failedFollowUpOp).toBeDefined();
          const failedOpId = String(failedFollowUpOp!.id);
          expect(commitFetchCount).toBe(2);
          const connAfterFail = await b.runtime.db.getExternalSyncConnection(
            fKbId,
            fConnId,
          );
          expect(connAfterFail?.pendingResync).toBe(true);
          expect(connAfterFail?.lastSyncStatus).toBe("failed");
          const logsAfterFail = recs(
            (
              await bApi.get(
                kb(
                  fKbId,
                  `/sync-connections/${fConnId}/logs?page=1&pageSize=20`,
                ),
              )
            ).logs,
          );
          expect(
            logsAfterFail.some(
              (l) => l.status === "failed" && l.trigger === "webhook",
            ),
          ).toBe(true);

          let triggered = 0;
          for (const end = Date.now() + 5_000; Date.now() < end;) {
            triggered = await b.runtime.syncService.tickScheduledSyncs();
            if (triggered > 0) break;
            await Bun.sleep(50);
          }
          expect(triggered).toBe(1);

          let retryOp: Rec | undefined;
          for (const end = Date.now() + 25_000; Date.now() < end;) {
            const ops = recs(
              (
                await bApi.get(
                  `${WS}/sync/operations?connectionId=${encodeURIComponent(fConnId)}&page=1&pageSize=20`,
                )
              ).operations,
            );
            const candidate = ops.find(
              (o) => String(o.id) !== initOpId && String(o.id) !== failedOpId,
            );
            if (candidate && isTerminal(candidate.status)) {
              retryOp = candidate;
              break;
            }
            await Bun.sleep(100);
          }
          expect(retryOp?.status).toBe("completed");
          const retryStages = asRecord(retryOp?.stages);
          expect(asRecord(retryStages.sync).status).toBe("completed");
          expect(asRecord(retryStages.compile).status).toBe("completed");
          expect(asRecord(retryStages.scenarios).status).toBe("completed");
          expect(commitFetchCount).toBe(3);
          const connAfterRetry = await b.runtime.db.getExternalSyncConnection(
            fKbId,
            fConnId,
          );
          expect(connAfterRetry?.pendingResync).toBe(false);
          expect(connAfterRetry?.lastSyncStatus).toBe("success");
          const fSources = recs(
            (await bApi.get(kb(fKbId, "/sources"))).sources,
          );
          expect(fSources).toHaveLength(1);
          expect(asRecord(fSources[0]!.metadata).commitSha).toBe(
            "followup-sha-2",
          );
          expect(
            asArray(
              (await bApi.search(fKbId, "Recovered Webhook Update")).results,
            ).length,
          ).toBeGreaterThan(0);
        } finally {
          releaseGate();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R3 P1-01: failed compile enqueue persists needs_compile and retry compiles newly added document",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "retry-sha-1";
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/initial.md": {
            blobSha: "blob-retry-init-1",
            markdown:
              "# Initial Runbook\n\n## Baseline Policy\n\nBaseline runbook compiled on first provision.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/retry-compile-docs") {
              return Response.json({
                id: 401,
                name: "retry-compile-docs",
                full_name: "acme/retry-compile-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/retry-compile-docs",
              });
            }
            if (p === "/repos/acme/retry-compile-docs/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/retry-compile-docs/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: Object.entries(files).map(([filePath, entry]) => ({
                  path: filePath,
                  type: "blob",
                  sha: entry.blobSha,
                  size: Buffer.byteLength(entry.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/retry-compile-docs/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r3-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
            WORKSPACE_MONTHLY_TOKEN_QUOTA: "1000",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "Retry Compile Repo",
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "retry-compile-docs",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_retry_compile_token",
            },
          };

          const initProv = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(initProv.deduplicated).toBe(false);
          const rKbId = String(asRecord(initProv.kb).id);
          const rConnId = String(asRecord(initProv.connection).id);
          const initOpId = String(asRecord(initProv.operation).id);
          expect((await waitBootOp(initOpId)).status).toBe("completed");
          expect(
            recs((await bApi.get(kb(rKbId, "/sources"))).sources),
          ).toHaveLength(1);
          const initJobs = recs((await bApi.get(kb(rKbId, "/jobs"))).jobs);
          expect(initJobs).toHaveLength(1);
          expect(initJobs[0]!.status).toBe("complete");
          expect(
            asArray((await bApi.search(rKbId, "Baseline Policy")).results)
              .length,
          ).toBeGreaterThan(0);
          expect(
            (await b.runtime.db.getExternalSyncConnection(rKbId, rConnId))
              ?.needsCompile,
          ).toBe(false);

          sha = "retry-sha-2";
          files["docs/retry-added.md"] = {
            blobSha: "blob-retry-added-1",
            markdown:
              "# Quota Retry Recovery\n\n## Zirconium Ledger Safeguard\n\nDurable pending state ensures this zirconium safeguard document compiles after enqueue rejection.\n",
          };
          await b.runtime.db.recordUsageEvent({
            id: "usg_e2e_r3_quota_block",
            workspaceId: "ws-default",
            kbId: rKbId,
            kind: "compile",
            inputTokens: 1000,
            outputTokens: 500,
            totalTokens: 1500,
            createdAt: new Date().toISOString(),
          });

          const blockedProv = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            429,
          );
          expect(asRecord(blockedProv.error).code).toBe("rate_limited");
          expect(
            recs((await bApi.get(kb(rKbId, "/sources"))).sources),
          ).toHaveLength(2);
          const jobsAfterBlock = recs(
            (await bApi.get(kb(rKbId, "/jobs"))).jobs,
          );
          expect(jobsAfterBlock).toHaveLength(1);
          expect(jobsAfterBlock[0]!.status).toBe("complete");
          const connAfterBlock = await b.runtime.db.getExternalSyncConnection(
            rKbId,
            rConnId,
          );
          expect(connAfterBlock?.needsCompile).toBe(true);
          expect(asRecord(connAfterBlock?.lastSyncCursor).commitSha).toBe(
            "retry-sha-1",
          );
          const opsAfterBlock = recs(
            (
              await bApi.get(
                `${WS}/sync/operations?connectionId=${encodeURIComponent(rConnId)}&page=1&pageSize=20&sortOrder=desc`,
              )
            ).operations,
          );
          const failedBlockOp = opsAfterBlock.find(
            (o) => String(o.id) !== initOpId,
          );
          expect(failedBlockOp?.status).toBe("failed");
          expect(asRecord(asRecord(failedBlockOp?.stages).sync).status).toBe(
            "completed",
          );
          expect(asRecord(asRecord(failedBlockOp?.stages).compile).status).toBe(
            "failed",
          );
          expect(
            asArray(
              (await bApi.search(rKbId, "Zirconium Ledger Safeguard")).results,
            ),
          ).toHaveLength(0);

          b.runtime.config.workspaceMonthlyTokenQuota = 10_000;
          const retryProv = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(retryProv.deduplicated).toBe(false);
          expect(String(asRecord(retryProv.kb).id)).toBe(rKbId);
          expect(String(asRecord(retryProv.connection).id)).toBe(rConnId);
          expect("needsCompile" in asRecord(retryProv.connection)).toBe(false);
          const retryRun = asRecord(retryProv.syncRun);
          expect(Number(retryRun.itemsAdded)).toBe(0);
          expect(Number(retryRun.itemsUpdated)).toBe(0);
          expect(Number(retryRun.itemsDeleted)).toBe(0);
          expect(Number(retryRun.itemsSkipped)).toBe(2);
          expect(typeof retryRun.compileJobId).toBe("string");
          expect(retryProv.compileJob).not.toBeNull();
          const retryOp = await waitBootOp(
            String(asRecord(retryProv.operation).id),
          );
          expect(retryOp.status).toBe("completed");
          const retryStages = asRecord(retryOp.stages);
          expect(asRecord(retryStages.sync).status).toBe("completed");
          expect(asRecord(retryStages.compile).status).toBe("completed");
          expect(asRecord(retryStages.scenarios).status).toBe("completed");
          const connAfterRetry = await b.runtime.db.getExternalSyncConnection(
            rKbId,
            rConnId,
          );
          expect(connAfterRetry?.needsCompile).toBe(false);
          expect(connAfterRetry?.lastSyncStatus).toBe("success");
          expect(asRecord(connAfterRetry?.lastSyncCursor).commitSha).toBe(
            "retry-sha-2",
          );
          const jobsAfterRetry = recs(
            (await bApi.get(kb(rKbId, "/jobs"))).jobs,
          );
          expect(jobsAfterRetry).toHaveLength(2);
          expect(jobsAfterRetry.every((j) => j.status === "complete")).toBe(
            true,
          );
          expect(
            asArray(
              (await bApi.search(rKbId, "Zirconium Ledger Safeguard")).results,
            ).length,
          ).toBeGreaterThan(0);
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R3 P1-04: legacy GHE unscoped URI upgrades in-place without duplicates and deletes cleanly when removed",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "ghe-sha-1";
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/legacy.md": {
            blobSha: "blob-legacy-1",
            markdown:
              "# Legacy GHE Runbook\n\n## Pre-Wave-1 Ingest\n\nOriginal legacy GHE document content.\n",
          },
          "docs/legacy-delete.md": {
            blobSha: "blob-legacy-del-1",
            markdown:
              "# Legacy GHE Retired\n\n## Deprecation Notice\n\nThis legacy document will be removed upstream.\n",
          },
        };
        const compareResponses: Record<string, Rec[]> = {};
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/legacy-ghe") {
              return Response.json({
                id: 501,
                name: "legacy-ghe",
                full_name: "acme/legacy-ghe",
                default_branch: "main",
                html_url: "https://ghe.internal/acme/legacy-ghe",
              });
            }
            if (p === "/repos/acme/legacy-ghe/commits/main") {
              return Response.json({ sha });
            }
            const cmpPrefix = "/repos/acme/legacy-ghe/compare/";
            if (p.startsWith(cmpPrefix)) {
              const range = p.slice(cmpPrefix.length);
              const diffFiles = compareResponses[range];
              if (diffFiles) return Response.json({ files: diffFiles });
              return new Response("Not Found", { status: 404 });
            }
            if (p === `/repos/acme/legacy-ghe/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: Object.entries(files).map(([filePath, entry]) => ({
                  path: filePath,
                  type: "blob",
                  sha: entry.blobSha,
                  size: Buffer.byteLength(entry.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/legacy-ghe/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r3-p104-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const scopedLegacyUri = `github://127.0.0.1:${up.port}/acme/legacy-ghe@main/docs/legacy.md`;
          const scopedDeleteUri = `github://127.0.0.1:${up.port}/acme/legacy-ghe@main/docs/legacy-delete.md`;
          const legacyUnscopedUri =
            "github://acme/legacy-ghe@main/docs/legacy.md";
          const legacyDeleteUnscopedUri =
            "github://acme/legacy-ghe@main/docs/legacy-delete.md";

          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "Legacy GHE Repo",
              syncDeletions: true,
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "legacy-ghe",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_legacy_ghe_token",
              },
            },
            202,
          );
          expect(prov.deduplicated).toBe(false);
          const gheKbId = String(asRecord(prov.kb).id);
          const gheConnId = String(asRecord(prov.connection).id);
          expect(asRecord(prov.operation).status).toBe("completed");

          const initSources = recs(
            (await bApi.get(kb(gheKbId, "/sources"))).sources,
          );
          expect(initSources).toHaveLength(2);
          const legacySrcId = String(
            initSources.find((s) => s.uri === scopedLegacyUri)!.id,
          );
          const legacyDeleteSrcId = String(
            initSources.find((s) => s.uri === scopedDeleteUri)!.id,
          );

          const rewriteToLegacyUri = async (
            sourceId: string,
            legacyUri: string,
          ) => {
            const existing = await b.runtime.db.getDataSource(
              gheKbId,
              sourceId,
            );
            expect(existing).not.toBeNull();
            const prevDocKey =
              typeof existing!.metadata.sourceDocObjectKey === "string"
                ? existing!.metadata.sourceDocObjectKey
                : undefined;
            const { sourceDocObjectKey: _dropDocKey, ...legacyMeta } =
              existing!.metadata;
            const stored =
              await b.runtime.kbService.storageManager.readSourceDocument(
                gheKbId,
                sourceId,
                prevDocKey,
              );
            if (stored) {
              await b.runtime.kbService.storageManager.saveSourceDocument(
                gheKbId,
                {
                  ...stored,
                  uri: legacyUri,
                },
              );
              if (prevDocKey) {
                await b.runtime.kbService.storageManager.deleteObjectKey(
                  prevDocKey,
                );
              }
            }
            await b.runtime.db.upsertDataSource({
              ...existing!,
              uri: legacyUri,
              metadata: {
                ...legacyMeta,
                externalUri: legacyUri,
              },
            });
          };

          await rewriteToLegacyUri(legacySrcId, legacyUnscopedUri);
          await rewriteToLegacyUri(legacyDeleteSrcId, legacyDeleteUnscopedUri);
          const seededSources = recs(
            (await bApi.get(kb(gheKbId, "/sources"))).sources,
          );
          expect(seededSources.map((s) => String(s.uri)).sort()).toEqual(
            [legacyDeleteUnscopedUri, legacyUnscopedUri].sort(),
          );
          const legacyClaimPage = "wiki/legacy-ghe-runbook.md";
          await bApi.putPage(
            gheKbId,
            legacyClaimPage,
            "---\ntitle: Legacy GHE Runbook\ntype: concept\nstatus: draft\n---\n\n## Pre-Wave-1 Ingest\n\nOriginal legacy GHE document content.\n",
          );
          await bApi.post(kb(gheKbId, "/pages/claims"), {
            path: legacyClaimPage,
            operations: [
              {
                op: "add",
                statement: "Legacy GHE document describes pre-Wave-1 ingest",
                evidence: [{ resource: legacyUnscopedUri }],
              },
            ],
          });

          sha = "ghe-sha-2";
          delete files["docs/legacy-delete.md"];
          const fullSyncRun = asRecord(
            (
              await bApi.post(
                kb(gheKbId, `/sync-connections/${gheConnId}/run`),
                { syncMode: "full" },
              )
            ).syncRun,
          );
          expect(Number(fullSyncRun.itemsAdded)).toBe(0);
          expect(Number(fullSyncRun.itemsUpdated)).toBe(0);
          expect(Number(fullSyncRun.itemsDeleted)).toBe(1);
          expect(Number(fullSyncRun.itemsSkipped)).toBe(1);
          expect(Number(fullSyncRun.driftIssueCount)).toBe(0);

          const sourcesAfterFull = recs(
            (await bApi.get(kb(gheKbId, "/sources"))).sources,
          );
          expect(sourcesAfterFull).toHaveLength(1);
          expect(sourcesAfterFull[0]!.id).toBe(legacySrcId);
          expect(sourcesAfterFull[0]!.uri).toBe(scopedLegacyUri);
          expect(asRecord(sourcesAfterFull[0]!.metadata).externalUri).toBe(
            scopedLegacyUri,
          );
          expect(
            asArray(asRecord(sourcesAfterFull[0]!.metadata).legacyExternalUris),
          ).toEqual([legacyUnscopedUri]);
          const resolverAfterUpgrade =
            await b.runtime.kbService.claimsService.createEvidenceResolver(
              gheKbId,
            );
          const resolvedLegacy =
            await resolverAfterUpgrade.resolve(legacyUnscopedUri);
          expect(resolvedLegacy).not.toBeNull();
          expect(resolvedLegacy?.evidence.resource).toBe(legacyUnscopedUri);
          expect(resolvedLegacy?.content).toContain(
            "Original legacy GHE document content.",
          );
          const inspectedAfterUpgrade =
            await b.runtime.kbService.claimsService.inspectPageClaims(
              gheKbId,
              legacyClaimPage,
            );
          expect(inspectedAfterUpgrade.claims).toHaveLength(1);
          expect(inspectedAfterUpgrade.claims[0]!.evidence).toEqual([
            legacyUnscopedUri,
          ]);
          expect(inspectedAfterUpgrade.issues).toHaveLength(0);
          const snapshotsAfterUpgrade = snapshotSources(
            await b.runtime.db.listDataSources(gheKbId),
          );
          expect(snapshotsAfterUpgrade.get(legacyUnscopedUri)?.sourceId).toBe(
            legacySrcId,
          );
          expect(snapshotsAfterUpgrade.get(legacyUnscopedUri)?.canonical).toBe(
            scopedLegacyUri,
          );
          expect(snapshotsAfterUpgrade.get(scopedLegacyUri)?.sourceId).toBe(
            legacySrcId,
          );
          const upgradedDocKey = String(
            asRecord(sourcesAfterFull[0]!.metadata).sourceDocObjectKey,
          );
          expect(upgradedDocKey.length).toBeGreaterThan(0);
          expect(
            (
              await b.runtime.kbService.storageManager.readSourceDocument(
                gheKbId,
                legacySrcId,
                upgradedDocKey,
              )
            )?.uri,
          ).toBe(scopedLegacyUri);
          expect(
            await b.runtime.db.getDataSource(gheKbId, legacyDeleteSrcId),
          ).toBeNull();

          await rewriteToLegacyUri(legacySrcId, legacyUnscopedUri);
          sha = "ghe-sha-3";
          files["docs/legacy.md"] = {
            blobSha: "blob-legacy-2",
            markdown:
              "# Legacy GHE Runbook\n\n## Updated After Upgrade\n\nUpdated content reconciles existing legacy source in place.\n",
          };
          compareResponses["ghe-sha-2...ghe-sha-3"] = [
            {
              filename: "docs/legacy.md",
              status: "modified",
              sha: "blob-legacy-2",
            },
          ];
          const incUpdateRun = asRecord(
            (
              await bApi.post(
                kb(gheKbId, `/sync-connections/${gheConnId}/run`),
                { syncMode: "incremental" },
              )
            ).syncRun,
          );
          expect(Number(incUpdateRun.itemsAdded)).toBe(0);
          expect(Number(incUpdateRun.itemsUpdated)).toBe(1);
          expect(Number(incUpdateRun.itemsDeleted)).toBe(0);
          const sourcesAfterUpdate = recs(
            (await bApi.get(kb(gheKbId, "/sources"))).sources,
          );
          expect(sourcesAfterUpdate).toHaveLength(1);
          expect(sourcesAfterUpdate[0]!.id).toBe(legacySrcId);
          expect(sourcesAfterUpdate[0]!.uri).toBe(scopedLegacyUri);
          expect(asRecord(sourcesAfterUpdate[0]!.metadata).externalUri).toBe(
            scopedLegacyUri,
          );
          expect(
            asArray(
              asRecord(sourcesAfterUpdate[0]!.metadata).legacyExternalUris,
            ),
          ).toEqual([legacyUnscopedUri]);
          expect(asRecord(sourcesAfterUpdate[0]!.metadata).commitSha).toBe(
            "ghe-sha-3",
          );
          const inspectedAfterUpdate =
            await b.runtime.kbService.claimsService.inspectPageClaims(
              gheKbId,
              legacyClaimPage,
            );
          expect(inspectedAfterUpdate.issues).toHaveLength(1);
          expect(inspectedAfterUpdate.issues[0]!.kind).toBe("stale");

          await rewriteToLegacyUri(legacySrcId, legacyUnscopedUri);
          sha = "ghe-sha-4";
          delete files["docs/legacy.md"];
          compareResponses["ghe-sha-3...ghe-sha-4"] = [
            {
              filename: "docs/legacy.md",
              status: "removed",
              sha: "blob-legacy-2",
            },
          ];
          const incDeleteRun = asRecord(
            (
              await bApi.post(
                kb(gheKbId, `/sync-connections/${gheConnId}/run`),
                { syncMode: "incremental" },
              )
            ).syncRun,
          );
          expect(Number(incDeleteRun.itemsDeleted)).toBe(1);
          expect(
            recs((await bApi.get(kb(gheKbId, "/sources"))).sources),
          ).toHaveLength(0);
          expect(
            await b.runtime.db.getDataSource(gheKbId, legacySrcId),
          ).toBeNull();
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R4 P1-01: failed source_chunks insert rolls back data_sources atomically and unchanged-revision retry persists chunks and compiles",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const sha = "chunk-fail-sha-1";
        const blobSha = "blob-chunk-fail-1";
        const markdown =
          "# Atomic Chunk Persistence\n\n## Cobalt Transaction Guard\n\nChunks and data source rows commit atomically so cobalt rollback recovery persists searchable chunks.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/chunk-fail-docs") {
              return Response.json({
                id: 601,
                name: "chunk-fail-docs",
                full_name: "acme/chunk-fail-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/chunk-fail-docs",
              });
            }
            if (p === "/repos/acme/chunk-fail-docs/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/chunk-fail-docs/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/atomic.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/chunk-fail-docs/contents/docs/atomic.md") {
              return Response.json({
                path: "docs/atomic.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let sql: SQL | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r4-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "Chunk Fail Atomic Repo",
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "chunk-fail-docs",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_chunk_fail_token",
            },
          };
          sql = new SQL({ url: b.runtime.config.databaseUrl, max: 1 });
          await sql.unsafe(`
            CREATE OR REPLACE FUNCTION fail_chunk_insert_once() RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'injected chunk insert failure';
            END;
            $$ LANGUAGE plpgsql;
          `);
          await sql.unsafe(`
            CREATE TRIGGER trg_fail_chunk_insert_once
              BEFORE INSERT ON source_chunks
              FOR EACH ROW EXECUTE FUNCTION fail_chunk_insert_once();
          `);

          const failRes = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            500,
          );
          expect(asRecord(failRes.error).code).toBe("internal_error");

          const opsAfterFail = recs(
            (
              await bApi.get(
                `${WS}/sync/operations?page=1&pageSize=20&sortOrder=desc`,
              )
            ).operations,
          );
          const failedOp = opsAfterFail.find((o) =>
            String(o.sourceIdentityKey).includes("acme/chunk-fail-docs"),
          );
          expect(failedOp).toBeDefined();
          expect(failedOp!.status).toBe("failed");
          expect(asRecord(asRecord(failedOp!.stages).sync).status).toBe(
            "failed",
          );
          const cKbId = String(failedOp!.kbId);
          const cConnId = String(failedOp!.connectionId);
          expect(
            recs((await bApi.get(kb(cKbId, "/sources"))).sources),
          ).toHaveLength(0);
          const [dsCountFail] = await sql.unsafe<Array<{ cnt: number }>>(
            "SELECT COUNT(*)::int AS cnt FROM data_sources WHERE kb_id = $1",
            [cKbId],
          );
          const [chunkCountFail] = await sql.unsafe<Array<{ cnt: number }>>(
            "SELECT COUNT(*)::int AS cnt FROM source_chunks WHERE kb_id = $1",
            [cKbId],
          );
          expect(dsCountFail?.cnt).toBe(0);
          expect(chunkCountFail?.cnt).toBe(0);
          const connAfterFail = await b.runtime.db.getExternalSyncConnection(
            cKbId,
            cConnId,
          );
          expect(connAfterFail?.lastSyncStatus).toBe("failed");
          expect(connAfterFail?.lastSyncCursor).toBeNull();
          expect(connAfterFail?.needsCompile).toBe(false);

          await sql.unsafe(
            "DROP TRIGGER IF EXISTS trg_fail_chunk_insert_once ON source_chunks",
          );
          await sql.unsafe("DROP FUNCTION IF EXISTS fail_chunk_insert_once()");

          const retryProv = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(retryProv.deduplicated).toBe(false);
          expect(String(asRecord(retryProv.kb).id)).toBe(cKbId);
          expect(String(asRecord(retryProv.connection).id)).toBe(cConnId);
          const retryRun = asRecord(retryProv.syncRun);
          expect(Number(retryRun.itemsAdded)).toBe(1);
          expect(Number(retryRun.itemsSkipped)).toBe(0);
          expect(retryProv.compileJob).not.toBeNull();
          const retryOp = await waitBootOp(
            String(asRecord(retryProv.operation).id),
          );
          expect(retryOp.status).toBe("completed");
          const retryStages = asRecord(retryOp.stages);
          expect(asRecord(retryStages.sync).status).toBe("completed");
          expect(asRecord(retryStages.compile).status).toBe("completed");
          expect(asRecord(retryStages.scenarios).status).toBe("completed");

          const sourcesAfterRetry = recs(
            (await bApi.get(kb(cKbId, "/sources"))).sources,
          );
          expect(sourcesAfterRetry).toHaveLength(1);
          expect(sourcesAfterRetry[0]!.status).toBe("ready");
          const srcId = String(sourcesAfterRetry[0]!.id);
          const [chunkCountRetry] = await sql.unsafe<Array<{ cnt: number }>>(
            "SELECT COUNT(*)::int AS cnt FROM source_chunks WHERE kb_id = $1 AND source_id = $2",
            [cKbId, srcId],
          );
          expect(chunkCountRetry?.cnt).toBeGreaterThan(0);
          const chunksApi = recs(
            (await bApi.get(kb(cKbId, `/sources/${srcId}/chunks`))).chunks,
          );
          expect(chunksApi.length).toBeGreaterThan(0);
          expect(chunksApi.map((c) => String(c.content)).join("\n")).toContain(
            "Cobalt Transaction Guard",
          );
          const chunkHits = await b.runtime.db.searchSourceChunks({
            workspaceId: "ws-default",
            kbIds: [cKbId],
            query: "cobalt rollback recovery",
            terms: ["cobalt", "rollback", "recovery"],
            limit: 5,
            mode: "bm25",
          });
          expect(chunkHits.length).toBeGreaterThan(0);
          const jobsAfterRetry = recs(
            (await bApi.get(kb(cKbId, "/jobs"))).jobs,
          );
          expect(jobsAfterRetry).toHaveLength(1);
          expect(jobsAfterRetry[0]!.status).toBe("complete");
          expect(
            recs((await bApi.get(kb(cKbId, "/pages"))).pages).length,
          ).toBeGreaterThan(0);
          expect(
            asArray(
              (await bApi.search(cKbId, "Cobalt Transaction Guard")).results,
            ).length,
          ).toBeGreaterThan(0);
          const connAfterRetry = await b.runtime.db.getExternalSyncConnection(
            cKbId,
            cConnId,
          );
          expect(connAfterRetry?.lastSyncStatus).toBe("success");
          expect(connAfterRetry?.needsCompile).toBe(false);
          expect(asRecord(connAfterRetry?.lastSyncCursor).commitSha).toBe(sha);
        } finally {
          if (sql) {
            await sql
              .unsafe(
                "DROP TRIGGER IF EXISTS trg_fail_chunk_insert_once ON source_chunks",
              )
              .catch(() => undefined);
            await sql
              .unsafe("DROP FUNCTION IF EXISTS fail_chunk_insert_once()")
              .catch(() => undefined);
            await sql.close();
          }
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R4 P1-02: remote document removal before mixed-case GitHub reprovisioning preserves cursor and deletes local source",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "case-sha-1";
        let compareCalled = false;
        const authHeaders: string[] = [];
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/keep.md": {
            blobSha: "blob-case-keep-1",
            markdown:
              "# Keep Policy\n\n## Active Guarantee\n\nRetained document after mixed-case reprovisioning.\n",
          },
          "docs/remove.md": {
            blobSha: "blob-case-remove-1",
            markdown:
              "# Remove Policy\n\n## Sunset Notice\n\nDocument removed upstream before mixed-case reprovisioning.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const auth = req.headers.get("authorization");
            if (auth) authHeaders.push(auth);
            const p = new URL(req.url).pathname.replace(
              /^\/repos\/acme\/case-delete-docs(?=\/|$)/iu,
              "/repos/acme/case-delete-docs",
            );
            if (p === "/repos/acme/case-delete-docs") {
              return Response.json({
                id: 602,
                name: "case-delete-docs",
                full_name: "acme/case-delete-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/case-delete-docs",
              });
            }
            if (p === "/repos/acme/case-delete-docs/commits/main") {
              return Response.json({ sha });
            }
            if (
              p ===
              "/repos/acme/case-delete-docs/compare/case-sha-1...case-sha-2"
            ) {
              compareCalled = true;
              return Response.json({
                files: [
                  {
                    filename: "docs/remove.md",
                    status: "removed",
                    sha: "blob-case-remove-1",
                  },
                ],
              });
            }
            if (p === `/repos/acme/case-delete-docs/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: Object.entries(files).map(([filePath, entry]) => ({
                  path: filePath,
                  type: "blob",
                  sha: entry.blobSha,
                  size: Buffer.byteLength(entry.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/case-delete-docs/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r4-p102-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };

          const initProv = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "Case Delete Repo",
              syncDeletions: true,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "case-delete-docs",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_case_delete_tok_v1",
              },
            },
            202,
          );
          expect(initProv.deduplicated).toBe(false);
          const mKbId = String(asRecord(initProv.kb).id);
          const mConnId = String(asRecord(initProv.connection).id);
          expect(
            (await waitBootOp(String(asRecord(initProv.operation).id))).status,
          ).toBe("completed");
          const initSources = recs(
            (await bApi.get(kb(mKbId, "/sources"))).sources,
          );
          expect(initSources).toHaveLength(2);
          const keepSrcId = String(
            initSources.find((s) => String(s.uri).endsWith("/docs/keep.md"))!
              .id,
          );
          const removeSrcId = String(
            initSources.find((s) => String(s.uri).endsWith("/docs/remove.md"))!
              .id,
          );
          const connBefore = await b.runtime.db.getExternalSyncConnection(
            mKbId,
            mConnId,
          );
          expect(asRecord(connBefore?.lastSyncCursor).commitSha).toBe(
            "case-sha-1",
          );

          authHeaders.length = 0;
          delete files["docs/remove.md"];
          sha = "case-sha-2";

          const reprov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "Case Delete Repo",
              syncDeletions: true,
              config: {
                baseUrl: origin,
                owner: "Acme",
                repo: "Case-Delete-Docs",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_case_delete_tok_v2",
              },
            },
            202,
          );
          expect(reprov.deduplicated).toBe(false);
          expect(String(asRecord(reprov.kb).id)).toBe(mKbId);
          expect(String(asRecord(reprov.connection).id)).toBe(mConnId);
          expect(compareCalled).toBe(true);
          expect(authHeaders).toContain("Bearer ghp_case_delete_tok_v2");
          const reprovRun = asRecord(reprov.syncRun);
          expect(Number(reprovRun.itemsAdded)).toBe(0);
          expect(Number(reprovRun.itemsUpdated)).toBe(0);
          expect(Number(reprovRun.itemsDeleted)).toBe(1);
          expect(Number(reprovRun.itemsSkipped)).toBe(1);
          expect(
            (await waitBootOp(String(asRecord(reprov.operation).id))).status,
          ).toBe("completed");

          const connAfter = await b.runtime.db.getExternalSyncConnection(
            mKbId,
            mConnId,
          );
          expect(connAfter?.lastSyncCursor).not.toBeNull();
          expect(asRecord(connAfter?.lastSyncCursor).commitSha).toBe(
            "case-sha-2",
          );
          expect(
            Object.keys(asRecord(asRecord(connAfter?.lastSyncCursor).files)),
          ).toEqual(["docs/keep.md"]);
          const sourcesAfter = recs(
            (await bApi.get(kb(mKbId, "/sources"))).sources,
          );
          expect(sourcesAfter).toHaveLength(1);
          expect(sourcesAfter[0]!.id).toBe(keepSrcId);
          expect(String(sourcesAfter[0]!.uri)).toContain("/docs/keep.md");
          expect(
            await b.runtime.db.getDataSource(mKbId, removeSrcId),
          ).toBeNull();
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R4 P1-03: interleaved schedule PATCH, credential rotation, and pause preserve all three changes",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let requiredToken = "initial_tok_r4";
        let lastTestAuth: string | null = null;
        const markdown =
          "# Concurrent Patch Repo\n\n## Atomic Update\n\nConcurrent metadata, status, and token updates never clobber one another.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const auth = req.headers.get("authorization");
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/concurrent-patch-docs") {
              lastTestAuth = auth;
              if (auth !== `Bearer ${requiredToken}`) {
                return new Response("Unauthorized", { status: 401 });
              }
              return Response.json({
                id: 603,
                name: "concurrent-patch-docs",
                full_name: "acme/concurrent-patch-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/concurrent-patch-docs",
              });
            }
            if (p === "/repos/acme/concurrent-patch-docs/commits/main") {
              return Response.json({ sha: "patch-sha-1" });
            }
            if (
              p === "/repos/acme/concurrent-patch-docs/git/trees/patch-sha-1"
            ) {
              return Response.json({
                sha: "patch-sha-1",
                truncated: false,
                tree: [
                  {
                    path: "docs/atomic.md",
                    type: "blob",
                    sha: "blob-patch-1",
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (
              p === "/repos/acme/concurrent-patch-docs/contents/docs/atomic.md"
            ) {
              return Response.json({
                path: "docs/atomic.md",
                sha: "blob-patch-1",
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let sql: SQL | null = null;
        let releaseLock = () => {};
        try {
          const b = await harness.boot("okfkb-e2e-r4-p103-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const baseConfig = {
            baseUrl: origin,
            owner: "acme",
            repo: "concurrent-patch-docs",
            branch: "main",
            pathPrefixes: ["docs"],
          };
          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "Concurrent Patch Repo",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: { ...baseConfig, token: "initial_tok_r4" },
            },
            202,
          );
          expect(asRecord(prov.operation).status).toBe("completed");
          const pKbId = String(asRecord(prov.kb).id);
          const pConnId = String(asRecord(prov.connection).id);
          const initDbConn = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(initDbConn).not.toBeNull();
          expect(initDbConn!.status).toBe("active");
          expect(initDbConn!.syncSchedule).toBeNull();
          const initEncryptedConfig = initDbConn!.encryptedConfig;
          const initTestRes = await bApi.post(
            kb(pKbId, `/sync-connections/${pConnId}/test`),
            {},
          );
          expect(initTestRes.ok).toBe(true);
          expect(lastTestAuth).toBe("Bearer initial_tok_r4");

          sql = new SQL({ url: b.runtime.config.databaseUrl, max: 1 });
          const lockGate = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          let markLocked = () => {};
          const locked = new Promise<void>((resolve) => {
            markLocked = resolve;
          });
          const lockHolder = sql.begin(async (tx) => {
            await tx.unsafe(
              "SELECT id FROM external_sync_connections WHERE kb_id = $1 AND id = $2 FOR UPDATE",
              [pKbId, pConnId],
            );
            markLocked();
            await lockGate;
          });
          await locked;
          const patchPromises = Promise.all([
            bApi.patch(kb(pKbId, `/sync-connections/${pConnId}`), {
              syncSchedule: "every:6h",
            }),
            bApi.patch(kb(pKbId, `/sync-connections/${pConnId}`), {
              status: "paused",
              config: { ...baseConfig, token: "rotated_tok_r4" },
            }),
          ]);
          await Bun.sleep(150);
          releaseLock();
          await lockHolder;
          const [patchA, patchB] = await patchPromises;
          expect(String(asRecord(patchA.connection).id)).toBe(pConnId);
          expect(String(asRecord(patchB.connection).id)).toBe(pConnId);

          const apiConns = recs(
            (await bApi.get(kb(pKbId, "/sync-connections"))).connections,
          );
          const apiConn = apiConns.find((c) => String(c.id) === pConnId);
          expect(apiConn).toBeDefined();
          expect(apiConn!.syncSchedule).toBe("every:6h");
          expect(apiConn!.status).toBe("paused");
          expect(asRecord(apiConn!.configSummary).hasToken).toBe(true);

          const dbConn = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(dbConn?.syncSchedule).toBe("every:6h");
          expect(dbConn?.status).toBe("paused");
          expect(dbConn?.encryptedConfig).not.toBe(initEncryptedConfig);

          requiredToken = "rotated_tok_r4";
          lastTestAuth = null;
          const testRes = await bApi.post(
            kb(pKbId, `/sync-connections/${pConnId}/test`),
            {},
          );
          expect(testRes.ok).toBe(true);
          expect(lastTestAuth).toBe("Bearer rotated_tok_r4");
        } finally {
          releaseLock();
          if (sql) await sql.close();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R5 P1-01: failed existing-source update rollback preserves committed object storage, source content API, and ClaimsService evidence",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const originalMd =
          "# Existing Source\n\n## Committed Baseline\n\nOriginal Committed Content for rollback preservation.\n";
        const rejectedMd =
          "# Existing Source\n\n## Rejected Draft\n\nRejected Draft Content that must never leak.\n";
        const acceptedMd =
          "# Existing Source\n\n## Accepted Update\n\nAccepted Updated Content committed cleanly.\n";
        let sha = "r5-exist-sha-1";
        let blobSha = "blob-r5-exist-1";
        let markdown = originalMd;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r5-rollback-existing") {
              return Response.json({
                id: 701,
                name: "r5-rollback-existing",
                full_name: "acme/r5-rollback-existing",
                default_branch: "main",
                html_url: "https://github.com/acme/r5-rollback-existing",
              });
            }
            if (p === "/repos/acme/r5-rollback-existing/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r5-rollback-existing/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/existing.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (
              p === "/repos/acme/r5-rollback-existing/contents/docs/existing.md"
            ) {
              return Response.json({
                path: "docs/existing.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let sql: SQL | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r5-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const waitJobComplete = async (kbIdTarget: string, jobId: string) => {
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              const job = recs(
                (await bApi.get(kb(kbIdTarget, "/jobs"))).jobs,
              ).find((j) => String(j.id) === jobId);
              if (job?.status === "complete" || job?.status === "failed") {
                return job;
              }
              await Bun.sleep(100);
            }
            return undefined;
          };
          const objectsRoot = path.join(b.dataDir, "objects");
          const listObjectKeys = () =>
            Array.from(
              new Bun.Glob("**/*").scanSync({
                cwd: objectsRoot,
                onlyFiles: true,
              }),
            ).sort();

          const initProv = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R5 Rollback Existing Repo",
              autoCompile: true,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r5-rollback-existing",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r5_rollback_token",
              },
            },
            202,
          );
          expect(initProv.deduplicated).toBe(false);
          const rKbId = String(asRecord(initProv.kb).id);
          const rConnId = String(asRecord(initProv.connection).id);
          const initOp = await waitBootOp(
            String(asRecord(initProv.operation).id),
          );
          expect(initOp.status).toBe("completed");
          expect(asRecord(asRecord(initOp.stages).compile).status).toBe(
            "completed",
          );

          const origSources = recs(
            (await bApi.get(kb(rKbId, "/sources"))).sources,
          );
          expect(origSources).toHaveLength(1);
          const origSourceId = String(origSources[0]!.id);
          const origSourceUri = String(origSources[0]!.uri);
          const origContentHash = String(origSources[0]!.contentHash);
          const origMeta = asRecord(origSources[0]!.metadata);
          const origDocKey = String(origMeta.sourceDocObjectKey);
          const origRawKey = String(origMeta.rawObjectKey);
          expect(origDocKey.length).toBeGreaterThan(0);
          expect(origRawKey.length).toBeGreaterThan(0);

          sql = new SQL({ url: b.runtime.config.databaseUrl, max: 1 });
          const readDbChunks = () =>
            sql!.unsafe<Array<{ chunk_index: number; content: string }>>(
              "SELECT chunk_index, content FROM source_chunks WHERE kb_id = $1 AND source_id = $2 ORDER BY chunk_index ASC",
              [rKbId, origSourceId],
            );
          const origChunks = await readDbChunks();
          expect(origChunks.length).toBeGreaterThan(0);
          expect(origChunks.map((c) => c.content).join("\n")).toContain(
            "Original Committed Content",
          );

          const verifyCommittedPreserved = async () => {
            const dbSource = await b.runtime.db.getDataSource(
              rKbId,
              origSourceId,
            );
            expect(dbSource).not.toBeNull();
            expect(dbSource!.contentHash).toBe(origContentHash);
            expect(dbSource!.metadata.sourceDocObjectKey).toBe(origDocKey);
            expect(dbSource!.metadata.rawObjectKey).toBe(origRawKey);
            expect(await readDbChunks()).toEqual(origChunks);

            const contentApi = await bApi.get(
              kb(rKbId, `/sources/${origSourceId}/content`),
            );
            expect(String(contentApi.markdown)).toContain(
              "Original Committed Content",
            );
            expect(String(contentApi.markdown)).not.toContain(
              "Rejected Draft Content",
            );

            const resolver =
              await b.runtime.kbService.claimsService.createEvidenceResolver(
                rKbId,
              );
            const extResolved = await resolver.resolve(origSourceUri);
            expect(extResolved).not.toBeNull();
            expect(extResolved?.content).toContain(
              "Original Committed Content",
            );
            expect(extResolved?.content).not.toContain(
              "Rejected Draft Content",
            );
            const docResolved = await resolver.resolve(`doc://${origSourceId}`);
            expect(docResolved).not.toBeNull();
            expect(docResolved?.content).toContain(
              "Original Committed Content",
            );
            expect(docResolved?.content).not.toContain(
              "Rejected Draft Content",
            );

            const os = b.runtime.kbService.storageManager.objectStore;
            expect(await os.exists(origDocKey)).toBe(true);
            expect(await os.exists(origRawKey)).toBe(true);
            expect(listObjectKeys()).toEqual([origDocKey, origRawKey].sort());
          };

          await verifyCommittedPreserved();

          await sql.unsafe(`
            CREATE OR REPLACE FUNCTION fail_r5_chunk_insert() RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'injected r5 chunk insert failure';
            END;
            $$ LANGUAGE plpgsql;
          `);
          await sql.unsafe(`
            CREATE TRIGGER trg_fail_r5_chunk_insert
              BEFORE INSERT ON source_chunks
              FOR EACH ROW EXECUTE FUNCTION fail_r5_chunk_insert();
          `);

          sha = "r5-exist-sha-2";
          blobSha = "blob-r5-exist-2";
          markdown = rejectedMd;
          const failedUpdate = await bApi.post(
            kb(rKbId, `/sync-connections/${rConnId}/run`),
            {},
            500,
          );
          expect(asRecord(failedUpdate.error).code).toBe("internal_error");

          await verifyCommittedPreserved();

          sha = "r5-exist-sha-3";
          blobSha = "blob-r5-exist-3";
          markdown = originalMd;
          const revertSync = await bApi.post(
            kb(rKbId, `/sync-connections/${rConnId}/run`),
            {},
            200,
          );
          const revertRun = asRecord(revertSync.syncRun);
          expect(revertRun.status).toBe("success");
          expect(Number(revertRun.itemsAdded)).toBe(0);
          expect(Number(revertRun.itemsUpdated)).toBe(0);
          expect(Number(revertRun.itemsSkipped)).toBe(1);
          expect(revertSync.compileJob).toBeNull();

          await verifyCommittedPreserved();

          await sql.unsafe(
            "DROP TRIGGER IF EXISTS trg_fail_r5_chunk_insert ON source_chunks",
          );
          await sql.unsafe("DROP FUNCTION IF EXISTS fail_r5_chunk_insert()");

          sha = "r5-exist-sha-4";
          blobSha = "blob-r5-exist-4";
          markdown = acceptedMd;
          const acceptSync = await bApi.post(
            kb(rKbId, `/sync-connections/${rConnId}/run`),
            {},
            200,
          );
          const acceptRun = asRecord(acceptSync.syncRun);
          expect(acceptRun.status).toBe("success");
          expect(Number(acceptRun.itemsUpdated)).toBe(1);
          const acceptCompileJob = asRecord(acceptSync.compileJob);
          expect(
            (await waitJobComplete(rKbId, String(acceptCompileJob.id)))?.status,
          ).toBe("complete");

          const updatedSource = await b.runtime.db.getDataSource(
            rKbId,
            origSourceId,
          );
          expect(updatedSource).not.toBeNull();
          expect(updatedSource!.contentHash).not.toBe(origContentHash);
          const newDocKey = String(updatedSource!.metadata.sourceDocObjectKey);
          const newRawKey = String(updatedSource!.metadata.rawObjectKey);
          expect(newDocKey).not.toBe(origDocKey);
          expect(newRawKey).not.toBe(origRawKey);

          const updatedContentApi = await bApi.get(
            kb(rKbId, `/sources/${origSourceId}/content`),
          );
          expect(String(updatedContentApi.markdown)).toContain(
            "Accepted Updated Content",
          );
          expect(String(updatedContentApi.markdown)).not.toContain(
            "Original Committed Content",
          );

          const updatedResolver =
            await b.runtime.kbService.claimsService.createEvidenceResolver(
              rKbId,
            );
          expect(
            (await updatedResolver.resolve(origSourceUri))?.content,
          ).toContain("Accepted Updated Content");
          expect(
            (await updatedResolver.resolve(`doc://${origSourceId}`))?.content,
          ).toContain("Accepted Updated Content");

          const updatedChunks = await readDbChunks();
          expect(updatedChunks.map((c) => c.content).join("\n")).toContain(
            "Accepted Updated Content",
          );
          expect(updatedChunks.map((c) => c.content).join("\n")).not.toContain(
            "Original Committed Content",
          );

          const os = b.runtime.kbService.storageManager.objectStore;
          expect(await os.exists(origDocKey)).toBe(false);
          expect(await os.exists(origRawKey)).toBe(false);
          expect(await os.exists(newDocKey)).toBe(true);
          expect(await os.exists(newRawKey)).toBe(true);
          expect(listObjectKeys()).toEqual([newDocKey, newRawKey].sort());
        } finally {
          if (sql) {
            await sql
              .unsafe(
                "DROP TRIGGER IF EXISTS trg_fail_r5_chunk_insert ON source_chunks",
              )
              .catch(() => undefined);
            await sql
              .unsafe("DROP FUNCTION IF EXISTS fail_r5_chunk_insert()")
              .catch(() => undefined);
            await sql.close();
          }
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R5 P1-02: truncated partial inventory persisting a newly discovered source that disappears upstream before full reconciliation deletes orphan and does not compile it",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "r5-trunc-sha-1";
        let truncated = true;
        let entries: Array<{ path: string; sha: string; markdown: string }> = [
          {
            path: "docs/ephemeral.md",
            sha: "blob-r5-ephemeral-1",
            markdown:
              "# Ephemeral Source\n\n## Disappearing Policy\n\nEphemeral orphan source must be deleted on full reconciliation and never compiled into Wiki.\n",
          },
        ];
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r5-truncated-orphan") {
              return Response.json({
                id: 702,
                name: "r5-truncated-orphan",
                full_name: "acme/r5-truncated-orphan",
                default_branch: "main",
                html_url: "https://github.com/acme/r5-truncated-orphan",
              });
            }
            if (p === "/repos/acme/r5-truncated-orphan/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r5-truncated-orphan/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated,
                tree: entries.map((e) => ({
                  path: e.path,
                  type: "blob",
                  sha: e.sha,
                  size: Buffer.byteLength(e.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r5-truncated-orphan/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const hit = entries.find((e) => e.path === filePath);
              if (hit) {
                return Response.json({
                  path: hit.path,
                  sha: hit.sha,
                  encoding: "base64",
                  content: Buffer.from(hit.markdown, "utf8").toString("base64"),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r5-p102-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const prov1 = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R5 Truncated Orphan Repo",
              syncDeletions: true,
              autoCompile: true,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r5-truncated-orphan",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r5_trunc_token",
              },
            },
            202,
          );
          expect(prov1.deduplicated).toBe(false);
          const tKbId = String(asRecord(prov1.kb).id);
          const tConnId = String(asRecord(prov1.connection).id);
          const run1 = asRecord(prov1.syncRun);
          expect(run1.status).toBe("partial");
          expect(Number(run1.itemsAdded)).toBe(1);
          expect(Number(run1.itemsDeleted)).toBe(0);
          expect(prov1.compileJob).toBeNull();
          expect(asRecord(prov1.operation).status).toBe("partial");

          const connAfterRun1 = await b.runtime.db.getExternalSyncConnection(
            tKbId,
            tConnId,
          );
          expect(connAfterRun1?.lastSyncStatus).toBe("partial");
          expect(connAfterRun1?.lastSyncCursor).toBeNull();
          expect(connAfterRun1?.needsCompile).toBe(true);
          expect(asRecord(connAfterRun1?.lastSyncSummary).truncated).toBe(true);

          const sourcesRun1 = recs(
            (await bApi.get(kb(tKbId, "/sources"))).sources,
          );
          expect(sourcesRun1).toHaveLength(1);
          expect(String(sourcesRun1[0]!.uri)).toContain("/docs/ephemeral.md");
          const orphanSrcId = String(sourcesRun1[0]!.id);
          const orphanDocKey = String(
            asRecord(sourcesRun1[0]!.metadata).sourceDocObjectKey,
          );
          const orphanRawKey = String(
            asRecord(sourcesRun1[0]!.metadata).rawObjectKey,
          );
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(await os.exists(orphanDocKey)).toBe(true);
          expect(await os.exists(orphanRawKey)).toBe(true);
          expect(recs((await bApi.get(kb(tKbId, "/jobs"))).jobs)).toHaveLength(
            0,
          );
          expect(
            recs((await bApi.get(kb(tKbId, "/pages"))).pages),
          ).toHaveLength(0);

          sha = "r5-trunc-sha-2";
          truncated = false;
          entries = [];

          const reconcileRes = await bApi.post(
            kb(tKbId, `/sync-connections/${tConnId}/run`),
            { syncMode: "incremental" },
            200,
          );
          const run2 = asRecord(reconcileRes.syncRun);
          expect(run2.syncMode).toBe("full");
          expect(run2.status).toBe("success");
          expect(Number(run2.itemsAdded)).toBe(0);
          expect(Number(run2.itemsUpdated)).toBe(0);
          expect(Number(run2.itemsDeleted)).toBe(1);
          expect(reconcileRes.compileJob).toBeNull();

          expect(
            recs((await bApi.get(kb(tKbId, "/sources"))).sources),
          ).toHaveLength(0);
          expect(await b.runtime.db.listDataSources(tKbId)).toHaveLength(0);
          expect(
            await b.runtime.db.getDataSource(tKbId, orphanSrcId),
          ).toBeNull();
          expect(await os.exists(orphanDocKey)).toBe(false);
          expect(await os.exists(orphanRawKey)).toBe(false);
          expect(recs((await bApi.get(kb(tKbId, "/jobs"))).jobs)).toHaveLength(
            0,
          );
          expect(
            recs((await bApi.get(kb(tKbId, "/pages"))).pages),
          ).toHaveLength(0);
          expect(
            asArray((await bApi.search(tKbId, "Ephemeral Source")).results),
          ).toHaveLength(0);

          const connAfterRun2 = await b.runtime.db.getExternalSyncConnection(
            tKbId,
            tConnId,
          );
          expect(connAfterRun2?.lastSyncStatus).toBe("success");
          expect(connAfterRun2?.needsCompile).toBe(false);
          expect(asRecord(connAfterRun2?.lastSyncCursor).commitSha).toBe(
            "r5-trunc-sha-2",
          );
          expect(asRecord(connAfterRun2?.lastSyncSummary).truncated).toBe(
            false,
          );
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R5 P2-01 & P2-02: failed needsCompile cooldown respected, newer webhook wakes immediately, and paused connection never fetches after lock",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let commitFetchCount = 0;
        const markdown =
          "# Cooldown & Pause Guard\n\n## Scheduler Discipline\n\nFailed compile retries respect cooldown and paused connections never fetch after lock.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r5-cooldown-pause") {
              return Response.json({
                id: 703,
                name: "r5-cooldown-pause",
                full_name: "acme/r5-cooldown-pause",
                default_branch: "main",
                html_url: "https://github.com/acme/r5-cooldown-pause",
              });
            }
            if (p === "/repos/acme/r5-cooldown-pause/commits/main") {
              commitFetchCount += 1;
              return Response.json({ sha: "r5-cd-sha-1" });
            }
            if (p === "/repos/acme/r5-cooldown-pause/git/trees/r5-cd-sha-1") {
              return Response.json({
                sha: "r5-cd-sha-1",
                truncated: false,
                tree: [
                  {
                    path: "docs/cooldown.md",
                    type: "blob",
                    sha: "blob-r5-cd-1",
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (
              p === "/repos/acme/r5-cooldown-pause/contents/docs/cooldown.md"
            ) {
              return Response.json({
                path: "docs/cooldown.md",
                sha: "blob-r5-cd-1",
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let sql: SQL | null = null;
        let releaseOpLock = () => {};
        try {
          const b = await harness.boot("okfkb-e2e-r5-p2-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "api",
            DEV_API_KEY: DEV_KEY,
            WORKSPACE_MONTHLY_TOKEN_QUOTA: "1000",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const webhookSecret = "whsec_r5_cooldown_secret";
          const pKbId = await bApi.createKb({
            name: "R5 Cooldown Pause KB",
            mode: "hybrid",
          });
          const createdConn = asRecord(
            (
              await bApi.post(
                kb(pKbId, "/sync-connections"),
                {
                  name: "R5 Cooldown Pause Repo",
                  type: "github",
                  syncSchedule: "every:1h",
                  autoCompile: true,
                  autoGenerateScenarios: false,
                  config: {
                    baseUrl: origin,
                    owner: "acme",
                    repo: "r5-cooldown-pause",
                    branch: "main",
                    pathPrefixes: ["docs"],
                    token: "ghp_r5_cd_token",
                    webhookSecret,
                  },
                },
                201,
              )
            ).connection,
          );
          const pConnId = String(createdConn.id);

          const waitConnRunSettled = async (expectedMinLogs: number) => {
            for (const end = Date.now() + 15_000; Date.now() < end;) {
              const logs = await b.runtime.db.listSyncRunLogs(pConnId, 20, 0);
              if (logs.length >= expectedMinLogs && logs[0]!.finishedAt) {
                const probe = await b.runtime.db.tryWithAdvisoryLock(
                  `sync:conn:${pConnId}`,
                  async () => true,
                );
                if (probe.acquired) return logs;
              }
              await Bun.sleep(50);
            }
            return b.runtime.db.listSyncRunLogs(pConnId, 20, 0);
          };
          const postPushWebhook = async (afterSha: string) => {
            const payload = JSON.stringify({
              ref: "refs/heads/main",
              after: afterSha,
              repository: { full_name: "acme/r5-cooldown-pause" },
            });
            const sig = `sha256=${createHmac("sha256", webhookSecret).update(payload).digest("hex")}`;
            return fetch(
              `${b.baseUrl}/api/v1/webhooks/sync/${encodeURIComponent(pConnId)}`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-GitHub-Event": "push",
                  "X-Hub-Signature-256": sig,
                },
                body: payload,
              },
            );
          };

          await b.runtime.db.recordUsageEvent({
            id: "usg_e2e_r5_p2_quota_block",
            workspaceId: "ws-default",
            kbId: pKbId,
            kind: "compile",
            inputTokens: 1000,
            outputTokens: 500,
            totalTokens: 1500,
            createdAt: new Date().toISOString(),
          });
          await b.runtime.db.setExternalSyncConnectionPendingResync(
            pKbId,
            pConnId,
            true,
          );

          const failRunRes = await bApi.post(
            kb(pKbId, `/sync-connections/${pConnId}/run`),
            {},
            429,
          );
          expect(asRecord(failRunRes.error).code).toBe("rate_limited");
          const connFail1 = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(connFail1?.status).toBe("error");
          expect(connFail1?.lastSyncStatus).toBe("failed");
          expect(connFail1?.needsCompile).toBe(true);
          expect(connFail1?.pendingResync).toBe(true);
          expect(connFail1?.pendingResyncSeq).toBe(1);
          expect(
            asRecord(connFail1?.lastSyncSummary).failedPendingResyncSeq,
          ).toBe(1);

          const lastSyncMs1 = Date.parse(connFail1!.lastSyncAt!);
          const fetchesBefore30s = commitFetchCount;
          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(lastSyncMs1 + 30_000),
            ),
          ).toBe(0);
          expect(commitFetchCount).toBe(fetchesBefore30s);

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(lastSyncMs1 + 6 * 60_000),
            ),
          ).toBe(1);
          const logsAfter6m = await waitConnRunSettled(2);
          expect(logsAfter6m).toHaveLength(2);
          expect(logsAfter6m[0]!.status).toBe("failed");
          expect(commitFetchCount).toBe(fetchesBefore30s + 1);

          const connFail2 = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(connFail2?.status).toBe("error");
          expect(connFail2?.needsCompile).toBe(true);
          expect(connFail2?.pendingResync).toBe(true);
          expect(connFail2?.pendingResyncSeq).toBe(1);
          expect(
            asRecord(connFail2?.lastSyncSummary).failedPendingResyncSeq,
          ).toBe(1);
          const lastSyncMs2 = Date.parse(connFail2!.lastSyncAt!);
          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(lastSyncMs2 + 30_000),
            ),
          ).toBe(0);

          b.runtime.config.workspaceMonthlyTokenQuota = 10_000;
          const lockedHook = await b.runtime.db.tryWithAdvisoryLock(
            `sync:conn:${pConnId}`,
            async () => {
              const res = await postPushWebhook("r5-cd-sha-2");
              return { status: res.status, body: asRecord(await res.json()) };
            },
          );
          expect(lockedHook.acquired).toBe(true);
          if (lockedHook.acquired) {
            expect(lockedHook.value.status).toBe(202);
            expect(lockedHook.value.body.accepted).toBe(true);
            expect(lockedHook.value.body.queuedFollowUp).toBe(true);
          }

          const connAfterHook = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(connAfterHook?.pendingResync).toBe(true);
          expect(connAfterHook?.pendingResyncSeq).toBe(2);
          expect(
            asRecord(connAfterHook?.lastSyncSummary).failedPendingResyncSeq,
          ).toBe(1);

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(lastSyncMs2 + 30_000),
            ),
          ).toBe(1);
          const logsAfterWake = await waitConnRunSettled(3);
          expect(logsAfterWake).toHaveLength(3);
          expect(logsAfterWake[0]!.status).toBe("success");
          expect(typeof logsAfterWake[0]!.compileJobId).toBe("string");

          const connAfterWake = await b.runtime.db.getExternalSyncConnection(
            pKbId,
            pConnId,
          );
          expect(connAfterWake?.status).toBe("active");
          expect(connAfterWake?.lastSyncStatus).toBe("success");
          expect(connAfterWake?.pendingResync).toBe(false);
          expect(connAfterWake?.needsCompile).toBe(false);
          expect(
            asRecord(connAfterWake?.lastSyncSummary).failedPendingResyncSeq,
          ).toBeUndefined();

          sql = new SQL({ url: b.runtime.config.databaseUrl, max: 2 });
          const opLockGate = new Promise<void>((resolve) => {
            releaseOpLock = resolve;
          });
          let markOpLocked = () => {};
          const opLocked = new Promise<void>((resolve) => {
            markOpLocked = resolve;
          });
          const opLockHolder = sql.begin(async (tx) => {
            const lockedRows = await tx.unsafe<Array<{ id: string }>>(
              "SELECT id FROM sync_provisioning_operations WHERE connection_id = $1 AND status = 'compiling' FOR UPDATE",
              [pConnId],
            );
            expect(lockedRows).toHaveLength(1);
            const doneAt = new Date().toISOString();
            await tx.unsafe(
              "UPDATE sync_provisioning_operations SET status = 'completed', finished_at = $1, updated_at = $1 WHERE id = $2",
              [doneAt, lockedRows[0]!.id],
            );
            markOpLocked();
            await opLockGate;
          });
          await opLocked;

          const fetchesBeforePause = commitFetchCount;
          const logsBeforePause = logsAfterWake.length;
          const raceTickPromise = b.runtime.syncService.tickScheduledSyncs(
            new Date(Date.now() + 2 * 3_600_000),
          );
          let sawTxWait = false;
          for (const end = Date.now() + 5_000; Date.now() < end;) {
            const [waiting] = await sql.unsafe<Array<{ cnt: number }>>(
              "SELECT COUNT(*)::int AS cnt FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'transactionid'",
            );
            if ((waiting?.cnt ?? 0) > 0) {
              sawTxWait = true;
              break;
            }
            await Bun.sleep(20);
          }
          expect(sawTxWait).toBe(true);

          await bApi.patch(kb(pKbId, `/sync-connections/${pConnId}`), {
            status: "paused",
          });
          releaseOpLock();
          await opLockHolder;

          expect(await raceTickPromise).toBe(0);
          expect(commitFetchCount).toBe(fetchesBeforePause);
          expect(
            await b.runtime.db.listSyncRunLogs(pConnId, 20, 0),
          ).toHaveLength(logsBeforePause);

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 4 * 3_600_000),
            ),
          ).toBe(0);
          expect(commitFetchCount).toBe(fetchesBeforePause);
          expect(
            await b.runtime.db.listSyncRunLogs(pConnId, 20, 0),
          ).toHaveLength(logsBeforePause);

          const pausedHookRes = await postPushWebhook("r5-cd-sha-3");
          expect(pausedHookRes.status).toBe(404);
          expect(commitFetchCount).toBe(fetchesBeforePause);
          expect(
            await b.runtime.db.listSyncRunLogs(pConnId, 20, 0),
          ).toHaveLength(logsBeforePause);
        } finally {
          releaseOpLock();
          if (sql) await sql.close();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R6 P1-01: deduplicated manual upload never inherits connector ownership or gets deleted on complete sync reconciliation",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const sharedMarkdown =
          "# Shared Policy Handbook\n\n## Manual Upload Isolation\n\nIdentical content uploaded manually must stay isolated from external connector reconciliation.\n";
        let sha = "r6-dedup-sha-1";
        let entries: Array<{ path: string; sha: string; markdown: string }> = [
          {
            path: "docs/shared-policy.md",
            sha: "blob-r6-shared-1",
            markdown: sharedMarkdown,
          },
        ];
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r6-dedup-isolation") {
              return Response.json({
                id: 801,
                name: "r6-dedup-isolation",
                full_name: "acme/r6-dedup-isolation",
                default_branch: "main",
                html_url: "https://github.com/acme/r6-dedup-isolation",
              });
            }
            if (p === "/repos/acme/r6-dedup-isolation/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r6-dedup-isolation/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: entries.map((e) => ({
                  path: e.path,
                  type: "blob",
                  sha: e.sha,
                  size: Buffer.byteLength(e.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r6-dedup-isolation/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const hit = entries.find((e) => e.path === filePath);
              if (hit) {
                return Response.json({
                  path: hit.path,
                  sha: hit.sha,
                  encoding: "base64",
                  content: Buffer.from(hit.markdown, "utf8").toString("base64"),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let sql: SQL | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r6-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R6 Dedup Isolation Repo",
              syncDeletions: true,
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r6-dedup-isolation",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r6_dedup_token",
              },
            },
            202,
          );
          expect(asRecord(prov.operation).status).toBe("completed");
          const dKbId = String(asRecord(prov.kb).id);
          const dConnId = String(asRecord(prov.connection).id);

          const initialSources = recs(
            (await bApi.get(kb(dKbId, "/sources"))).sources,
          );
          expect(initialSources).toHaveLength(1);
          const syncedSource = initialSources[0]!;
          const syncedSourceId = String(syncedSource.id);
          const syncedMeta = asRecord(syncedSource.metadata);
          const syncedDocKey = String(syncedMeta.sourceDocObjectKey);
          const syncedRawKey = String(syncedMeta.rawObjectKey);
          expect(asRecord(syncedSource.config).externalConnectionId).toBe(
            dConnId,
          );

          const uploadRes = await bApi.post(
            kb(dKbId, "/sources"),
            {
              type: "upload",
              name: "manual-shared-policy.md",
              filename: "manual-shared-policy.md",
              mimeType: "text/markdown",
              content: sharedMarkdown,
            },
            201,
          );
          const manualSource = asRecord(uploadRes.source);
          const manualSourceId = String(manualSource.id);
          expect(manualSourceId).not.toBe(syncedSourceId);
          const manualConfig = asRecord(manualSource.config);
          const manualMeta = asRecord(manualSource.metadata);
          expect(manualMeta.deduplicatedFrom).toBe(syncedSourceId);
          expect(manualConfig.externalConnectionId).toBeUndefined();
          expect(manualMeta.externalConnectionId).toBeUndefined();
          expect(manualMeta.connectorType).toBeUndefined();
          expect(manualMeta.externalUri).toBeUndefined();
          expect(manualMeta.legacyExternalUris).toBeUndefined();
          const manualDocKey = String(manualMeta.sourceDocObjectKey);
          expect(manualDocKey.length).toBeGreaterThan(0);
          expect(manualDocKey).not.toBe(syncedDocKey);
          expect(
            manualDocKey.startsWith(`sources/${dKbId}/${manualSourceId}.`),
          ).toBe(true);
          const manualRawKey = String(manualMeta.rawObjectKey);
          expect(manualRawKey.length).toBeGreaterThan(0);
          expect(manualRawKey).not.toBe(syncedRawKey);
          const sm = b.runtime.kbService.storageManager;
          const os = sm.objectStore;
          expect(await os.exists(manualDocKey)).toBe(true);
          expect(await os.exists(manualRawKey)).toBe(true);

          sql = new SQL({ url: b.runtime.config.databaseUrl, max: 1 });
          const [manualRow] = await sql.unsafe<
            Array<{
              external_connection_id: string | null;
              external_uri: string | null;
            }>
          >(
            "SELECT external_connection_id, external_uri FROM data_sources WHERE kb_id = $1 AND id = $2",
            [dKbId, manualSourceId],
          );
          expect(manualRow?.external_connection_id).toBeNull();
          expect(manualRow?.external_uri).toBeNull();
          expect(
            (
              await b.runtime.db.listDataSourcesByExternalConnection(
                dKbId,
                dConnId,
              )
            ).map((s) => s.id),
          ).toEqual([syncedSourceId]);

          const chunksBefore = recs(
            (await bApi.get(kb(dKbId, `/sources/${manualSourceId}/chunks`)))
              .chunks,
          );
          expect(chunksBefore.length).toBeGreaterThan(0);

          sha = "r6-dedup-sha-2";
          entries = [];
          const reconcileRes = await bApi.post(
            kb(dKbId, `/sync-connections/${dConnId}/run`),
            { syncMode: "full" },
            200,
          );
          const reconcileRun = asRecord(reconcileRes.syncRun);
          expect(reconcileRun.status).toBe("success");
          expect(Number(reconcileRun.itemsDeleted)).toBe(1);

          const remainingSources = recs(
            (await bApi.get(kb(dKbId, "/sources"))).sources,
          );
          expect(remainingSources).toHaveLength(1);
          expect(String(remainingSources[0]!.id)).toBe(manualSourceId);
          expect(
            await b.runtime.db.getDataSource(dKbId, syncedSourceId),
          ).toBeNull();
          expect(await os.exists(syncedDocKey)).toBe(false);
          expect(await os.exists(syncedRawKey)).toBe(false);

          const manualContent = await bApi.get(
            kb(dKbId, `/sources/${manualSourceId}/content`),
          );
          expect(String(manualContent.markdown)).toContain(
            "Manual Upload Isolation",
          );
          const chunksAfter = recs(
            (await bApi.get(kb(dKbId, `/sources/${manualSourceId}/chunks`)))
              .chunks,
          );
          expect(chunksAfter).toEqual(chunksBefore);
          expect(await os.exists(manualDocKey)).toBe(true);
          expect(await os.exists(manualRawKey)).toBe(true);
        } finally {
          if (sql) await sql.close();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R6 P1-02: retry after 429 compile enqueue forces complete-inventory reconciliation, deletes upstream-removed orphan, and excludes it from compile and search",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "r6-orphan-sha-a";
        let compareCalls = 0;
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/stable.md": {
            blobSha: "blob-r6-stable-1",
            markdown:
              "# Stable Anchor Guide\n\n## Cobalt Permanent Rule\n\nStable anchor documentation remains compiled across retries.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r6-quota-orphan") {
              return Response.json({
                id: 802,
                name: "r6-quota-orphan",
                full_name: "acme/r6-quota-orphan",
                default_branch: "main",
                html_url: "https://github.com/acme/r6-quota-orphan",
              });
            }
            if (p === "/repos/acme/r6-quota-orphan/commits/main") {
              return Response.json({ sha });
            }
            if (p.startsWith("/repos/acme/r6-quota-orphan/compare/")) {
              compareCalls += 1;
              if (p.endsWith("/r6-orphan-sha-a...r6-orphan-sha-b")) {
                return Response.json({
                  files: [
                    {
                      filename: "docs/ephemeral.md",
                      status: "added",
                      sha: "blob-r6-ephemeral-1",
                    },
                  ],
                });
              }
              return Response.json({ files: [] });
            }
            if (p === `/repos/acme/r6-quota-orphan/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: Object.entries(files).map(([filePath, entry]) => ({
                  path: filePath,
                  type: "blob",
                  sha: entry.blobSha,
                  size: Buffer.byteLength(entry.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r6-quota-orphan/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r6-p102-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
            WORKSPACE_MONTHLY_TOKEN_QUOTA: "1000",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "R6 Quota Orphan Repo",
            syncDeletions: true,
            autoCompile: true,
            autoGenerateScenarios: false,
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "r6-quota-orphan",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_r6_quota_orphan_token",
            },
          };

          const provA = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          const qKbId = String(asRecord(provA.kb).id);
          const qConnId = String(asRecord(provA.connection).id);
          expect(
            (await waitBootOp(String(asRecord(provA.operation).id))).status,
          ).toBe("completed");
          const sourcesA = recs(
            (await bApi.get(kb(qKbId, "/sources"))).sources,
          );
          expect(sourcesA).toHaveLength(1);
          const stableSourceId = String(sourcesA[0]!.id);
          expect(
            asArray((await bApi.search(qKbId, "Cobalt Permanent Rule")).results)
              .length,
          ).toBeGreaterThan(0);

          sha = "r6-orphan-sha-b";
          files["docs/ephemeral.md"] = {
            blobSha: "blob-r6-ephemeral-1",
            markdown:
              "# Ephemeral Quota Draft\n\n## Xenon Phantom Clause\n\nThis ephemeral xenon phantom clause is removed before quota recovery and must never compile.\n",
          };
          await b.runtime.db.recordUsageEvent({
            id: "usg_e2e_r6_p102_quota_block",
            workspaceId: "ws-default",
            kbId: qKbId,
            kind: "compile",
            inputTokens: 1000,
            outputTokens: 500,
            totalTokens: 1500,
            createdAt: new Date().toISOString(),
          });

          const blockedB = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            429,
          );
          expect(asRecord(blockedB.error).code).toBe("rate_limited");
          const sourcesB = recs(
            (await bApi.get(kb(qKbId, "/sources"))).sources,
          );
          expect(sourcesB).toHaveLength(2);
          const ephemeralSource = sourcesB.find(
            (s) => String(s.id) !== stableSourceId,
          )!;
          const ephemeralSourceId = String(ephemeralSource.id);
          const ephemeralDocKey = String(
            asRecord(ephemeralSource.metadata).sourceDocObjectKey,
          );
          const ephemeralRawKey = String(
            asRecord(ephemeralSource.metadata).rawObjectKey,
          );
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(await os.exists(ephemeralDocKey)).toBe(true);
          expect(await os.exists(ephemeralRawKey)).toBe(true);
          const connAfterB = await b.runtime.db.getExternalSyncConnection(
            qKbId,
            qConnId,
          );
          expect(connAfterB?.needsCompile).toBe(true);
          expect(connAfterB?.lastSyncStatus).toBe("failed");
          expect(asRecord(connAfterB?.lastSyncCursor).commitSha).toBe(
            "r6-orphan-sha-a",
          );

          delete files["docs/ephemeral.md"];
          sha = "r6-orphan-sha-c";
          const compareCallsBeforeRetry = compareCalls;
          b.runtime.config.workspaceMonthlyTokenQuota = 10_000;

          const retryC = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          const retryRun = asRecord(retryC.syncRun);
          expect(compareCalls).toBe(compareCallsBeforeRetry);
          expect(retryRun.syncMode).toBe("full");
          expect(retryRun.status).toBe("success");
          expect(Number(retryRun.itemsAdded)).toBe(0);
          expect(Number(retryRun.itemsUpdated)).toBe(0);
          expect(Number(retryRun.itemsDeleted)).toBe(1);
          expect(Number(retryRun.itemsSkipped)).toBe(1);
          expect(
            (await waitBootOp(String(asRecord(retryC.operation).id))).status,
          ).toBe("completed");

          const sourcesC = recs(
            (await bApi.get(kb(qKbId, "/sources"))).sources,
          );
          expect(sourcesC).toHaveLength(1);
          expect(String(sourcesC[0]!.id)).toBe(stableSourceId);
          expect(
            await b.runtime.db.getDataSource(qKbId, ephemeralSourceId),
          ).toBeNull();
          expect(await os.exists(ephemeralDocKey)).toBe(false);
          expect(await os.exists(ephemeralRawKey)).toBe(false);

          const connAfterC = await b.runtime.db.getExternalSyncConnection(
            qKbId,
            qConnId,
          );
          expect(connAfterC?.needsCompile).toBe(false);
          expect(connAfterC?.lastSyncStatus).toBe("success");
          expect(asRecord(connAfterC?.lastSyncCursor).commitSha).toBe(
            "r6-orphan-sha-c",
          );

          expect(
            asArray((await bApi.search(qKbId, "Cobalt Permanent Rule")).results)
              .length,
          ).toBeGreaterThan(0);
          expect(
            asArray((await bApi.search(qKbId, "Xenon Phantom Clause")).results),
          ).toHaveLength(0);
          const pagesC = recs((await bApi.get(kb(qKbId, "/pages"))).pages);
          expect(
            pagesC.some((p) =>
              JSON.stringify(p).toLowerCase().includes("ephemeral"),
            ),
          ).toBe(false);
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R6 P2-01: concurrent readers recover seamlessly when sync supersedes and deletes earlier versioned object keys",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "r6-conc-sha-1";
        let blobSha = "blob-r6-conc-1";
        let markdown =
          "# Concurrent Reader Doc\n\n## Revision One\n\nConcurrent Alpha Baseline Content.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r6-concurrent-readers") {
              return Response.json({
                id: 803,
                name: "r6-concurrent-readers",
                full_name: "acme/r6-concurrent-readers",
                default_branch: "main",
                html_url: "https://github.com/acme/r6-concurrent-readers",
              });
            }
            if (p === "/repos/acme/r6-concurrent-readers/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r6-concurrent-readers/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/concurrent.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (
              p ===
              "/repos/acme/r6-concurrent-readers/contents/docs/concurrent.md"
            ) {
              return Response.json({
                path: "docs/concurrent.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let restoreGetText: (() => void) | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r6-p201-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R6 Concurrent Readers Repo",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r6-concurrent-readers",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r6_conc_token",
              },
            },
            202,
          );
          expect(asRecord(prov.operation).status).toBe("completed");
          const cKbId = String(asRecord(prov.kb).id);
          const cConnId = String(asRecord(prov.connection).id);

          const staleSourcesV1 = await b.runtime.db.listDataSources(cKbId);
          expect(staleSourcesV1).toHaveLength(1);
          const staleSourceV1 = staleSourcesV1[0]!;
          const v1DocKey = String(staleSourceV1.metadata.sourceDocObjectKey);
          const v1RawKey = String(staleSourceV1.metadata.rawObjectKey);
          const staleResolver =
            await b.runtime.kbService.claimsService.createEvidenceResolver(
              cKbId,
            );

          sha = "r6-conc-sha-2";
          blobSha = "blob-r6-conc-2";
          markdown =
            "# Concurrent Reader Doc\n\n## Revision Two\n\nConcurrent Beta Superseded Content.\n";
          const syncV2 = await bApi.post(
            kb(cKbId, `/sync-connections/${cConnId}/run`),
            {},
            200,
          );
          expect(Number(asRecord(syncV2.syncRun).itemsUpdated)).toBe(1);

          const sm = b.runtime.kbService.storageManager;
          const os = sm.objectStore;
          const sourceV2 = await b.runtime.db.getDataSource(
            cKbId,
            staleSourceV1.id,
          );
          expect(sourceV2).not.toBeNull();
          const v2DocKey = String(sourceV2!.metadata.sourceDocObjectKey);
          expect(v2DocKey).not.toBe(v1DocKey);
          expect(await os.exists(v1DocKey)).toBe(false);
          expect(await os.exists(v1RawKey)).toBe(false);
          expect(await os.exists(v2DocKey)).toBe(true);
          expect(
            await sm.readSourceDocument(cKbId, staleSourceV1.id, v1DocKey),
          ).toBeNull();

          const recovered = await readSourceDocumentWithRetry(
            b.runtime.db,
            sm,
            cKbId,
            staleSourceV1,
          );
          expect(recovered).not.toBeNull();
          expect(recovered!.source.contentHash).toBe(sourceV2!.contentHash);
          expect(recovered!.source.metadata.sourceDocObjectKey).toBe(v2DocKey);
          expect(recovered!.source.metadata.commitSha).toBe("r6-conc-sha-2");
          expect(recovered!.document.markdown).toContain(
            "Concurrent Beta Superseded Content",
          );

          const extEv = await staleResolver.resolve(staleSourceV1.uri!);
          expect(extEv).not.toBeNull();
          expect(extEv!.content).toContain(
            "Concurrent Beta Superseded Content",
          );
          const docEv = await staleResolver.resolve(
            `doc://${staleSourceV1.id}`,
          );
          expect(docEv).not.toBeNull();
          expect(docEv!.content).toContain(
            "Concurrent Beta Superseded Content",
          );

          const catalog = await buildSourceCatalog(
            b.runtime.kbService,
            cKbId,
            staleSourcesV1,
          );
          expect(catalog.descriptors).toHaveLength(1);
          expect(catalog.descriptors[0]!.id).toBe(staleSourceV1.id);
          const catalogText = await catalog.readers.get(staleSourceV1.id)!();
          expect(catalogText).toContain("Concurrent Beta Superseded Content");

          sha = "r6-conc-sha-3";
          blobSha = "blob-r6-conc-3";
          markdown =
            "# Concurrent Reader Doc\n\n## Revision Three\n\nConcurrent Gamma Interleaved Content.\n";
          const origGetText = os.getText.bind(os);
          let intercepted = false;
          os.getText = async (key: string) => {
            if (!intercepted && key === v2DocKey) {
              intercepted = true;
              const syncV3 = await bApi.post(
                kb(cKbId, `/sync-connections/${cConnId}/run`),
                {},
                200,
              );
              expect(Number(asRecord(syncV3.syncRun).itemsUpdated)).toBe(1);
            }
            return origGetText(key);
          };
          restoreGetText = () => {
            os.getText = origGetText;
          };

          const interleavedContent = await bApi.get(
            kb(cKbId, `/sources/${staleSourceV1.id}/content`),
          );
          expect(intercepted).toBe(true);
          expect(String(interleavedContent.markdown)).toContain(
            "Concurrent Gamma Interleaved Content",
          );
          expect(await os.exists(v2DocKey)).toBe(false);
          const sourceV3 = await b.runtime.db.getDataSource(
            cKbId,
            staleSourceV1.id,
          );
          const v3DocKey = String(sourceV3!.metadata.sourceDocObjectKey);
          expect(v3DocKey).not.toBe(v2DocKey);
          expect(await os.exists(v3DocKey)).toBe(true);
          const interleavedSource = asRecord(interleavedContent.source);
          const interleavedMeta = asRecord(interleavedSource.metadata);
          expect(interleavedSource.contentHash).toBe(sourceV3!.contentHash);
          expect(interleavedSource.contentHash).not.toBe(sourceV2!.contentHash);
          expect(interleavedMeta.sourceDocObjectKey).toBe(v3DocKey);
          expect(interleavedMeta.sourceDocObjectKey).not.toBe(v2DocKey);
          expect(interleavedMeta.commitSha).toBe("r6-conc-sha-3");

          os.getText = origGetText;
          const domainPath = String(
            asRecord(
              (
                await bApi.post(kb(cKbId, "/domains"), {
                  title: "并发读取域",
                  owner: "平台组",
                  body: "验证并发读取时的来源版本一致性",
                })
              ).page,
            ).path,
          );
          await bApi.post(kb(cKbId, "/pages/verify"), {
            page: domainPath,
            publish: true,
          });
          await bApi.putPage(
            cKbId,
            "wiki/concurrent-step.md",
            `---\ntitle: 并发读取依据页\ntype: source-summary\nstatus: stable\nsources:\n  - resource: doc://${staleSourceV1.id}\n---\n\n## 规则\n\n核对并发读取来源版本。\n`,
          );
          const scenPath = String(
            asRecord(
              (
                await bApi.post(kb(cKbId, "/scenarios"), {
                  title: "并发证据校验",
                  owner: "平台组",
                  domain: domainPath,
                  body: "## 流程\n\n验证来源版本一致性。",
                  questions: [],
                  steps: [
                    {
                      page: "wiki/concurrent-step.md",
                      action: "核对并发读取依据页",
                    },
                  ],
                })
              ).page,
            ).path,
          );
          await bApi.post(kb(cKbId, "/pages/verify"), {
            page: scenPath,
            publish: true,
          });
          const scenItem = recs(
            (await bApi.get(kb(cKbId, "/scenarios"))).items,
          ).find((item) => item.path === scenPath)!;
          const evEntry = recs(scenItem.evidence).find(
            (ev) => ev.sourceId === staleSourceV1.id,
          )!;
          expect(evEntry.currentVersion).toBe(sourceV3!.contentHash);

          sha = "r6-conc-sha-4";
          blobSha = "blob-r6-conc-4";
          markdown =
            "# Concurrent Reader Doc\n\n## Revision Four\n\nConcurrent Delta Stale Evidence Content.\n";
          let evIntercepted = false;
          os.getText = async (key: string) => {
            if (!evIntercepted && key === v3DocKey) {
              evIntercepted = true;
              const syncV4 = await bApi.post(
                kb(cKbId, `/sync-connections/${cConnId}/run`),
                {},
                200,
              );
              expect(Number(asRecord(syncV4.syncRun).itemsUpdated)).toBe(1);
            }
            return origGetText(key);
          };

          const conflictEv = await bApi.post(
            kb(cKbId, "/scenarios/evidence"),
            {
              scenario: scenPath,
              resource: String(evEntry.resource),
            },
            409,
          );
          expect(evIntercepted).toBe(true);
          expect(asRecord(conflictEv.error).code).toBe("conflict");
          expect(JSON.stringify(conflictEv)).not.toContain(
            "Concurrent Delta Stale Evidence Content",
          );

          os.getText = origGetText;
          const freshEv = await bApi.post(
            kb(cKbId, "/scenarios/evidence"),
            {
              scenario: scenPath,
              resource: String(evEntry.resource),
            },
            200,
          );
          expect(String(freshEv.text)).toContain(
            "Concurrent Delta Stale Evidence Content",
          );
        } finally {
          restoreGetText?.();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R7 P1-02: interleaved upload deduplication abandons superseded connector candidate and persists original bytes",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const markdownA =
          "# Deduplication Baseline\n\n## Revision A Only\n\nUnique Alpha Dedup Payload 101.";
        const markdownB =
          "# Deduplication Superseded\n\n## Revision B Only\n\nUnique Beta Connector Payload 202.";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(markdownA)
          .digest("hex");
        const hashB = new Bun.CryptoHasher("sha256")
          .update(markdownB)
          .digest("hex");
        let sha = "r7-dedup-sha-a";
        let blobSha = "blob-r7-dedup-a";
        let markdown = markdownA;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r7-dedup-race") {
              return Response.json({
                id: 804,
                name: "r7-dedup-race",
                full_name: "acme/r7-dedup-race",
                default_branch: "main",
                html_url: "https://github.com/acme/r7-dedup-race",
              });
            }
            if (p === "/repos/acme/r7-dedup-race/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r7-dedup-race/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/shared.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/r7-dedup-race/contents/docs/shared.md") {
              return Response.json({
                path: "docs/shared.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let restoreGetText: (() => void) | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r7-p102-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R7 Dedup Race Repo",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r7-dedup-race",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r7_dedup_token",
              },
            },
            202,
          );
          expect(asRecord(prov.operation).status).toBe("completed");
          const dKbId = String(asRecord(prov.kb).id);
          const dConnId = String(asRecord(prov.connection).id);

          const initialSources = await b.runtime.db.listDataSources(dKbId);
          expect(initialSources).toHaveLength(1);
          const syncedSourceA = initialSources[0]!;
          expect(syncedSourceA.contentHash).toBe(hashA);
          const docKeyA = String(syncedSourceA.metadata.sourceDocObjectKey);
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(await os.exists(docKeyA)).toBe(true);

          sha = "r7-dedup-sha-b";
          blobSha = "blob-r7-dedup-b";
          markdown = markdownB;
          const origGetText = os.getText.bind(os);
          let intercepted = false;
          os.getText = async (key: string) => {
            if (!intercepted && key === docKeyA) {
              intercepted = true;
              const syncB = await bApi.post(
                kb(dKbId, `/sync-connections/${dConnId}/run`),
                {},
                200,
              );
              expect(Number(asRecord(syncB.syncRun).itemsUpdated)).toBe(1);
            }
            return origGetText(key);
          };
          restoreGetText = () => {
            os.getText = origGetText;
          };

          const uploadRes = await bApi.post(
            kb(dKbId, "/sources"),
            {
              type: "upload",
              name: "user-upload-a.md",
              filename: "user-upload-a.md",
              mimeType: "text/markdown",
              content: markdownA,
            },
            201,
          );
          expect(intercepted).toBe(true);
          expect(await os.exists(docKeyA)).toBe(false);

          const uploaded = asRecord(uploadRes.source);
          const uploadedId = String(uploaded.id);
          const uploadedMeta = asRecord(uploaded.metadata);
          expect(uploadedId).not.toBe(syncedSourceA.id);
          expect(uploaded.contentHash).toBe(hashA);
          expect(uploaded.contentHash).not.toBe(hashB);
          expect(uploadedMeta.deduplicatedFrom).toBeUndefined();

          const rawArtifact = await origGetText(
            String(uploadedMeta.rawObjectKey),
          );
          expect(rawArtifact).toBe(markdownA);

          const uploadedContent = await bApi.get(
            kb(dKbId, `/sources/${uploadedId}/content`),
          );
          expect(String(uploadedContent.markdown)).toContain(
            "Unique Alpha Dedup Payload 101",
          );
          expect(String(uploadedContent.markdown)).not.toContain(
            "Unique Beta Connector Payload 202",
          );

          const uploadedChunks = await b.runtime.db.listSourceChunks(
            dKbId,
            uploadedId,
          );
          expect(uploadedChunks.length).toBeGreaterThan(0);
          const joinedChunks = uploadedChunks.map((c) => c.content).join("\n");
          expect(joinedChunks).toContain("Unique Alpha Dedup Payload 101");
          expect(joinedChunks).not.toContain(
            "Unique Beta Connector Payload 202",
          );

          const connectorAfter = await b.runtime.db.getDataSource(
            dKbId,
            syncedSourceA.id,
          );
          expect(connectorAfter?.contentHash).toBe(hashB);
        } finally {
          restoreGetText?.();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R7 P1-03: mid-fetch credential rotation keeps durable needs_reconcile true and forces full reconciliation to delete orphaned source",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let sha = "r7-rot-sha-a";
        let compareCalls = 0;
        let resolveFetchStarted!: () => void;
        let resolveRotationDone!: () => void;
        const fetchStarted = new Promise<void>((r) => {
          resolveFetchStarted = r;
        });
        const rotationDone = new Promise<void>((r) => {
          resolveRotationDone = r;
        });
        let pausedOnce = false;
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/stable.md": {
            blobSha: "blob-r7-stable-1",
            markdown:
              "# Stable Rotation Guide\n\n## Permanent Policy\n\nStable policy survives credential rotation.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r7-cred-rotate") {
              return Response.json({
                id: 805,
                name: "r7-cred-rotate",
                full_name: "acme/r7-cred-rotate",
                default_branch: "main",
                html_url: "https://github.com/acme/r7-cred-rotate",
              });
            }
            if (p === "/repos/acme/r7-cred-rotate/commits/main") {
              return Response.json({ sha });
            }
            if (p.startsWith("/repos/acme/r7-cred-rotate/compare/")) {
              compareCalls += 1;
              if (p.endsWith("/r7-rot-sha-a...r7-rot-sha-b")) {
                return Response.json({
                  files: [
                    {
                      filename: "docs/ephemeral.md",
                      status: "added",
                      sha: "blob-r7-ephemeral-1",
                    },
                  ],
                });
              }
              return Response.json({ files: [] });
            }
            if (p === `/repos/acme/r7-cred-rotate/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: Object.entries(files).map(([filePath, entry]) => ({
                  path: filePath,
                  type: "blob",
                  sha: entry.blobSha,
                  size: Buffer.byteLength(entry.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r7-cred-rotate/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              if (filePath === "docs/ephemeral.md" && !pausedOnce) {
                pausedOnce = true;
                resolveFetchStarted();
                await rotationDone;
              }
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r7-p103-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const provA = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R7 Cred Rotate Repo",
              syncDeletions: true,
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r7-cred-rotate",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r7_initial_token_1",
              },
            },
            202,
          );
          expect(asRecord(provA.operation).status).toBe("completed");
          expect("needsReconcile" in asRecord(provA.connection)).toBe(false);
          const rKbId = String(asRecord(provA.kb).id);
          const rConnId = String(asRecord(provA.connection).id);
          const connAfterA = await b.runtime.db.getExternalSyncConnection(
            rKbId,
            rConnId,
          );
          expect(connAfterA?.needsReconcile).toBe(false);
          expect(asRecord(connAfterA?.lastSyncCursor).commitSha).toBe(
            "r7-rot-sha-a",
          );
          const sourcesA = recs(
            (await bApi.get(kb(rKbId, "/sources"))).sources,
          );
          expect(sourcesA).toHaveLength(1);
          const stableId = String(sourcesA[0]!.id);

          sha = "r7-rot-sha-b";
          files["docs/ephemeral.md"] = {
            blobSha: "blob-r7-ephemeral-1",
            markdown:
              "# Ephemeral Rotation Draft\n\n## Temporary Section\n\nShould be deleted after full reconciliation.\n",
          };

          const syncBPromise = bApi.post(
            kb(rKbId, `/sync-connections/${rConnId}/run`),
            {},
            200,
          );
          await fetchStarted;
          const patchRes = await bApi.patch(
            kb(rKbId, `/sync-connections/${rConnId}`),
            {
              config: {
                token: "ghp_r7_rotated_token_2",
              },
            },
            200,
          );
          expect("needsReconcile" in asRecord(patchRes.connection)).toBe(false);
          resolveRotationDone();

          const syncB = await syncBPromise;
          const runB = asRecord(syncB.syncRun);
          expect(runB.status).toBe("success");
          expect(Number(runB.itemsAdded)).toBe(1);

          const connAfterB = await b.runtime.db.getExternalSyncConnection(
            rKbId,
            rConnId,
          );
          expect(connAfterB?.lastSyncStatus).toBe("success");
          expect(asRecord(connAfterB?.lastSyncCursor).commitSha).toBe(
            "r7-rot-sha-a",
          );
          expect(connAfterB?.needsReconcile).toBe(true);
          expect(connAfterB?.needsCompile).toBe(false);

          const sourcesB = recs(
            (await bApi.get(kb(rKbId, "/sources"))).sources,
          );
          expect(sourcesB).toHaveLength(2);
          const ephemeralSrc = sourcesB.find((s) => String(s.id) !== stableId)!;
          const ephemeralId = String(ephemeralSrc.id);
          const ephemeralDocKey = String(
            asRecord(ephemeralSrc.metadata).sourceDocObjectKey,
          );
          const ephemeralRawKey = String(
            asRecord(ephemeralSrc.metadata).rawObjectKey,
          );
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(await os.exists(ephemeralDocKey)).toBe(true);
          expect(await os.exists(ephemeralRawKey)).toBe(true);

          delete files["docs/ephemeral.md"];
          sha = "r7-rot-sha-c";
          const compareCallsBeforeC = compareCalls;
          const syncC = await bApi.post(
            kb(rKbId, `/sync-connections/${rConnId}/run`),
            {},
            200,
          );
          const runC = asRecord(syncC.syncRun);
          expect(compareCalls).toBe(compareCallsBeforeC);
          expect(runC.syncMode).toBe("full");
          expect(runC.status).toBe("success");
          expect(Number(runC.itemsAdded)).toBe(0);
          expect(Number(runC.itemsUpdated)).toBe(0);
          expect(Number(runC.itemsDeleted)).toBe(1);
          expect(Number(runC.itemsSkipped)).toBe(1);

          const sourcesC = recs(
            (await bApi.get(kb(rKbId, "/sources"))).sources,
          );
          expect(sourcesC).toHaveLength(1);
          expect(String(sourcesC[0]!.id)).toBe(stableId);
          expect(
            await b.runtime.db.getDataSource(rKbId, ephemeralId),
          ).toBeNull();
          expect(await os.exists(ephemeralDocKey)).toBe(false);
          expect(await os.exists(ephemeralRawKey)).toBe(false);

          const connAfterC = await b.runtime.db.getExternalSyncConnection(
            rKbId,
            rConnId,
          );
          expect(connAfterC?.needsReconcile).toBe(false);
          expect(connAfterC?.lastSyncStatus).toBe("success");
          expect(asRecord(connAfterC?.lastSyncCursor).commitSha).toBe(
            "r7-rot-sha-c",
          );
          const listedConns = recs(
            (await bApi.get(kb(rKbId, "/sync-connections"))).connections,
          );
          expect("needsReconcile" in listedConns[0]!).toBe(false);
        } finally {
          resolveRotationDone();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R7 P2-01: LocalObjectStore normalizes post-exists ENOENT to null for retry while rethrowing non-missing errors",
      { timeout: 30_000 },
      async () => {
        const origBunFile = Bun.file;
        try {
          const b = await harness.boot("okfkb-e2e-r7-p201-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const pKbId = await bApi.createKb({
            name: "R7 Missing Object KB",
            mode: "hybrid",
            language: "en",
          });
          const sm = b.runtime.kbService.storageManager;
          const os = sm.objectStore;
          const srcId = "src_r7_p201_toctou";
          const now = new Date().toISOString();
          const hashV1 = new Bun.CryptoHasher("sha256")
            .update("# V1")
            .digest("hex");
          const hashV2 = new Bun.CryptoHasher("sha256")
            .update("# V2 Latest")
            .digest("hex");
          const v1DocKey = await sm.saveSourceDocument(
            pKbId,
            {
              sourceId: srcId,
              markdown: "# V1",
              pages: [{ page_number: 1, text: "# V1" }],
              contentHash: hashV1,
            },
            "v1_toctou",
          );
          const v2DocKey = await sm.saveSourceDocument(
            pKbId,
            {
              sourceId: srcId,
              markdown: "# V2 Latest",
              pages: [{ page_number: 1, text: "# V2 Latest" }],
              contentHash: hashV2,
            },
            "v2_toctou",
          );
          const staleSourceV1 = {
            id: srcId,
            kbId: pKbId,
            type: "git" as const,
            name: "toctou.md",
            uri: "github://acme/repo@main/docs/toctou.md",
            status: "ready" as const,
            config: {},
            contentHash: hashV1,
            metadata: {
              sourceDocObjectKey: v1DocKey,
              commitSha: "sha-v1",
            },
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          const latestSourceV2 = {
            ...staleSourceV1,
            contentHash: hashV2,
            metadata: {
              sourceDocObjectKey: v2DocKey,
              commitSha: "sha-v2",
            },
          };
          await b.runtime.db.upsertDataSource(latestSourceV2);

          const directProbeKey = `sources/${pKbId}/direct-enoent-probe.txt`;
          await os.put(directProbeKey, "ephemeral-direct-probe");
          const lockedKey = `sources/${pKbId}/locked-eacces.json`;
          await os.put(lockedKey, '{"markdown":"locked"}');

          const v1FullPath = path.resolve(sm.dataDir, "objects", v1DocKey);
          const probeFullPath = path.resolve(
            sm.dataDir,
            "objects",
            directProbeKey,
          );
          const lockedFullPath = path.resolve(sm.dataDir, "objects", lockedKey);

          let probeTrapTriggered = false;
          let retryTrapTriggered = false;
          let eaccesTrapTriggered = false;

          Bun.file = ((
            target: string | URL | number | Uint8Array | ArrayBufferLike,
            opts?: BlobPropertyBag,
          ) => {
            const real = origBunFile(target as string, opts);
            if (typeof target !== "string") return real;
            if (target === probeFullPath && !probeTrapTriggered) {
              probeTrapTriggered = true;
              return {
                exists: async () => {
                  expect(await real.exists()).toBe(true);
                  await rm(target, { force: true });
                  return true;
                },
                text: () => real.text(),
                bytes: () => real.bytes(),
              } as unknown as ReturnType<typeof origBunFile>;
            }
            if (target === v1FullPath && !retryTrapTriggered) {
              retryTrapTriggered = true;
              return {
                exists: async () => {
                  expect(await real.exists()).toBe(true);
                  await rm(target, { force: true });
                  return true;
                },
                text: () => real.text(),
                bytes: () => real.bytes(),
              } as unknown as ReturnType<typeof origBunFile>;
            }
            if (target === lockedFullPath) {
              eaccesTrapTriggered = true;
              const makePermErr = () =>
                Object.assign(new Error("EACCES: permission denied"), {
                  code: "EACCES",
                });
              return {
                exists: async () => true,
                text: async () => {
                  throw makePermErr();
                },
                bytes: async () => {
                  throw makePermErr();
                },
              } as unknown as ReturnType<typeof origBunFile>;
            }
            return real;
          }) as typeof Bun.file;

          expect(await os.getText(directProbeKey)).toBeNull();
          expect(probeTrapTriggered).toBe(true);

          const recovered = await readSourceDocumentWithRetry(
            b.runtime.db,
            sm,
            pKbId,
            staleSourceV1,
          );
          expect(retryTrapTriggered).toBe(true);
          expect(recovered).not.toBeNull();
          expect(recovered!.source.contentHash).toBe(hashV2);
          expect(recovered!.source.metadata.sourceDocObjectKey).toBe(v2DocKey);
          expect(recovered!.source.metadata.commitSha).toBe("sha-v2");
          expect(recovered!.document.markdown).toBe("# V2 Latest");

          let caughtTextErr: unknown = null;
          try {
            await os.getText(lockedKey);
          } catch (err) {
            caughtTextErr = err;
          }
          expect(eaccesTrapTriggered).toBe(true);
          expect(caughtTextErr instanceof Error).toBe(true);
          expect((caughtTextErr as { code?: string }).code).toBe("EACCES");

          let caughtBytesErr: unknown = null;
          try {
            await os.getBytes(lockedKey);
          } catch (err) {
            caughtBytesErr = err;
          }
          expect(caughtBytesErr instanceof Error).toBe(true);
          expect((caughtBytesErr as { code?: string }).code).toBe("EACCES");

          expect(isMissingObjectError({ code: "ENOENT" })).toBe(true);
          expect(isMissingObjectError({ code: "NoSuchKey" })).toBe(true);
          expect(isMissingObjectError({ name: "NotFound" })).toBe(true);
          expect(isMissingObjectError({ statusCode: 404 })).toBe(true);
          expect(isMissingObjectError({ status: 404 })).toBe(true);
          expect(
            isMissingObjectError({ $metadata: { httpStatusCode: 404 } }),
          ).toBe(true);
          expect(isMissingObjectError({ code: "EACCES" })).toBe(false);
          expect(isMissingObjectError({ code: "EIO" })).toBe(false);
        } finally {
          Bun.file = origBunFile;
        }
      },
    );

    test(
      "auto-provisioning R8 P1-01: Feishu empty scope guard rejects PATCH and direct empty-scope sync while allowing credentials-only discovery",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        let authCalls = 0;
        let docCalls = 0;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/open-apis/auth/v3/tenant_access_token/internal") {
              authCalls += 1;
              return Response.json({
                code: 0,
                tenant_access_token: "t-r8-feishu-token",
                expire: 7200,
              });
            }
            if (p === "/open-apis/wiki/v2/spaces") {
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
            if (p === "/open-apis/docx/v1/documents/doc_kyc_01") {
              docCalls += 1;
              return Response.json({
                code: 0,
                data: {
                  document: {
                    document_id: "doc_kyc_01",
                    revision_id: 1,
                    title: "商户入网审核规范",
                  },
                },
              });
            }
            if (p === "/open-apis/docx/v1/documents/doc_kyc_01/blocks") {
              docCalls += 1;
              return Response.json({
                code: 0,
                data: {
                  items: [
                    {
                      block_id: "b1",
                      block_type: 1,
                      children: ["b2", "b3"],
                      page: {
                        elements: [
                          { text_run: { content: "商户入网审核规范" } },
                        ],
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
          const b = await harness.boot("okfkb-e2e-r8-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const fKbId = await bApi.createKb({
            name: "R8 Feishu Scope Guard KB",
            mode: "hybrid",
            language: "zh-CN",
          });
          const credsOnly = {
            baseUrl: origin,
            appId: "cli_r8_scope_app",
            appSecret: "sec_r8_scope_secret",
          };

          const testDisc = await bApi.post(
            kb(fKbId, "/sync-connections/test"),
            { type: "feishu", config: credsOnly },
            200,
          );
          expect(testDisc.ok).toBe(true);
          expect(asRecord(testDisc.details).visibleSpaces).toBe(1);

          const browseDisc = await bApi.post(
            kb(fKbId, "/sync-connections/browse"),
            { type: "feishu", config: credsOnly },
            200,
          );
          const spaces = recs(browseDisc.items);
          expect(spaces).toHaveLength(1);
          expect(spaces[0]!.id).toBe("spc_ops_01");
          expect(spaces[0]!.kind).toBe("space");

          const createdConn = asRecord(
            (
              await bApi.post(
                kb(fKbId, "/sync-connections"),
                {
                  type: "feishu",
                  name: "Feishu R8 Scope Guard",
                  syncDeletions: true,
                  autoCompile: false,
                  autoGenerateScenarios: false,
                  config: {
                    ...credsOnly,
                    documentIds: ["doc_kyc_01"],
                  },
                },
                201,
              )
            ).connection,
          );
          const fConnId = String(createdConn.id);

          const initRun = asRecord(
            (
              await bApi.post(
                kb(fKbId, `/sync-connections/${fConnId}/run`),
                { syncMode: "full" },
                200,
              )
            ).syncRun,
          );
          expect(initRun.status).toBe("success");
          expect(Number(initRun.itemsAdded)).toBe(1);
          expect(Number(initRun.itemsDeleted)).toBe(0);

          const sourcesBefore = recs(
            (await bApi.get(kb(fKbId, "/sources"))).sources,
          );
          expect(sourcesBefore).toHaveLength(1);
          const ownedSourceId = String(sourcesBefore[0]!.id);
          expect(sourcesBefore[0]!.uri).toBe("feishu://doc/doc_kyc_01");

          const patchEmpty = await bApi.patch(
            kb(fKbId, `/sync-connections/${fConnId}`),
            { config: { documentIds: [] } },
            400,
          );
          expect(asRecord(patchEmpty.error).code).toBe("bad_request");

          const patchBlank = await bApi.patch(
            kb(fKbId, `/sync-connections/${fConnId}`),
            { config: { documentIds: ["   "] } },
            400,
          );
          expect(asRecord(patchBlank.error).code).toBe("bad_request");

          const connsAfterPatch = recs(
            (await bApi.get(kb(fKbId, "/sync-connections"))).connections,
          );
          expect(
            asArray(asRecord(connsAfterPatch[0]!.configSummary).documentIds),
          ).toEqual(["doc_kyc_01"]);

          const sourcesAfterPatch = recs(
            (await bApi.get(kb(fKbId, "/sources"))).sources,
          );
          expect(sourcesAfterPatch).toHaveLength(1);
          expect(String(sourcesAfterPatch[0]!.id)).toBe(ownedSourceId);

          const followUpRun = asRecord(
            (
              await bApi.post(
                kb(fKbId, `/sync-connections/${fConnId}/run`),
                { syncMode: "full" },
                200,
              )
            ).syncRun,
          );
          expect(followUpRun.status).toBe("success");
          expect(Number(followUpRun.itemsDeleted)).toBe(0);
          expect(
            recs((await bApi.get(kb(fKbId, "/sources"))).sources).map((s) =>
              String(s.id),
            ),
          ).toEqual([ownedSourceId]);

          const authBeforeDirect = authCalls;
          const docBeforeDirect = docCalls;
          let emptyArrayErr: unknown = null;
          await feishuConnectorPlugin
            .fetchChanges({ ...credsOnly, documentIds: [] }, null, "full")
            .catch((err: unknown) => {
              emptyArrayErr = err;
            });
          expect(emptyArrayErr instanceof AppError).toBe(true);
          expect((emptyArrayErr as AppError).status).toBe(400);
          expect((emptyArrayErr as AppError).code).toBe("bad_request");

          let omittedScopeErr: unknown = null;
          await feishuConnectorPlugin
            .fetchChanges(credsOnly, null, "full")
            .catch((err: unknown) => {
              omittedScopeErr = err;
            });
          expect(omittedScopeErr instanceof AppError).toBe(true);
          expect((omittedScopeErr as AppError).status).toBe(400);
          expect((omittedScopeErr as AppError).code).toBe("bad_request");
          expect(authCalls).toBe(authBeforeDirect);
          expect(docCalls).toBe(docBeforeDirect);
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R8 P1-02: duplicate canonical URIs prefer newer ready source across snapshotSources, scenarios, and ClaimsService after delete and recreate",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const markdownV1 =
          "# Duplicate URI Policy\n\n## Revision One\n\nLegacy Alpha Rule Retained From First Connection.";
        const markdownV2 =
          "# Duplicate URI Policy\n\n## Revision Two\n\nAuthoritative Beta Rule Synced From Recreated Connection.";
        const hashV1 = new Bun.CryptoHasher("sha256")
          .update(markdownV1)
          .digest("hex");
        const hashV2 = new Bun.CryptoHasher("sha256")
          .update(markdownV2)
          .digest("hex");
        let sha = "r8-dup-sha-1";
        let blobSha = "blob-r8-dup-1";
        let markdown = markdownV1;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r8-dup-canonical") {
              return Response.json({
                id: 811,
                name: "r8-dup-canonical",
                full_name: "acme/r8-dup-canonical",
                default_branch: "main",
                html_url: "https://github.com/acme/r8-dup-canonical",
              });
            }
            if (p === "/repos/acme/r8-dup-canonical/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r8-dup-canonical/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/policy.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/r8-dup-canonical/contents/docs/policy.md") {
              return Response.json({
                path: "docs/policy.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r8-p102-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const dKbId = await bApi.createKb({
            name: "R8 Duplicate Canonical URI KB",
            mode: "hybrid",
            language: "zh-CN",
          });
          const connConfig = {
            baseUrl: origin,
            owner: "acme",
            repo: "r8-dup-canonical",
            branch: "main",
            pathPrefixes: ["docs"],
            token: "ghp_r8_dup_token",
          };

          const conn1Id = String(
            asRecord(
              (
                await bApi.post(
                  kb(dKbId, "/sync-connections"),
                  {
                    type: "github",
                    name: "R8 Dup Conn 1",
                    autoCompile: false,
                    autoGenerateScenarios: false,
                    config: connConfig,
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const run1 = asRecord(
            (
              await bApi.post(
                kb(dKbId, `/sync-connections/${conn1Id}/run`),
                {},
                200,
              )
            ).syncRun,
          );
          expect(Number(run1.itemsAdded)).toBe(1);

          const sourcesV1 = await b.runtime.db.listDataSources(dKbId);
          expect(sourcesV1).toHaveLength(1);
          const s1 = sourcesV1[0]!;
          const canonicalUri = s1.uri!;
          expect(s1.contentHash).toBe(hashV1);

          const domainPath = String(
            asRecord(
              (
                await bApi.post(kb(dKbId, "/domains"), {
                  title: "重复来源域",
                  owner: "平台组",
                  body: "验证删除并重建连接后同名规范 URI 解析最新来源",
                })
              ).page,
            ).path,
          );
          await bApi.post(kb(dKbId, "/pages/verify"), {
            page: domainPath,
            publish: true,
          });
          const claimPage = "wiki/dup-canonical-policy.md";
          await bApi.putPage(
            dKbId,
            claimPage,
            `---\ntitle: 重复来源规范页\ntype: source-summary\nstatus: stable\nsources:\n  - resource: ${canonicalUri}\n---\n\n## 规则\n\n核对重复规范 URI 的最新来源版本。\n`,
          );
          await bApi.post(kb(dKbId, "/pages/claims"), {
            path: claimPage,
            operations: [
              {
                op: "add",
                statement: "Policy cites canonical URI at initial revision",
                evidence: [{ resource: canonicalUri }],
              },
            ],
          });
          const scenPath = String(
            asRecord(
              (
                await bApi.post(kb(dKbId, "/scenarios"), {
                  title: "重复规范URI核验",
                  owner: "平台组",
                  domain: domainPath,
                  body: "## 流程\n\n核对同名规范 URI 解析到最新来源。",
                  questions: [],
                  steps: [
                    {
                      page: claimPage,
                      action: "核对重复来源规范页",
                    },
                  ],
                })
              ).page,
            ).path,
          );

          await bApi.del(kb(dKbId, `/sync-connections/${conn1Id}`), 200);
          expect(await b.runtime.db.listDataSources(dKbId)).toHaveLength(1);

          await Bun.sleep(30);
          sha = "r8-dup-sha-2";
          blobSha = "blob-r8-dup-2";
          markdown = markdownV2;

          const conn2Id = String(
            asRecord(
              (
                await bApi.post(
                  kb(dKbId, "/sync-connections"),
                  {
                    type: "github",
                    name: "R8 Dup Conn 2",
                    autoCompile: false,
                    autoGenerateScenarios: false,
                    config: connConfig,
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const run2 = asRecord(
            (
              await bApi.post(
                kb(dKbId, `/sync-connections/${conn2Id}/run`),
                {},
                200,
              )
            ).syncRun,
          );
          expect(Number(run2.itemsAdded)).toBe(1);

          const allSources = await b.runtime.db.listDataSources(dKbId);
          expect(allSources).toHaveLength(2);
          const s2 = allSources.find((src) => src.id !== s1.id)!;
          expect(s2.uri).toBe(canonicalUri);
          expect(s2.contentHash).toBe(hashV2);
          expect(allSources[0]!.id).toBe(s2.id);
          expect(allSources[1]!.id).toBe(s1.id);

          const directSnap = snapshotSources(allSources).get(canonicalUri);
          expect(directSnap?.sourceId).toBe(s2.id);
          expect(directSnap?.version).toBe(hashV2);
          expect(directSnap?.revision).toBe("r8-dup-sha-2");

          const kbRec = (await b.runtime.db.getKnowledgeBase(dKbId))!;
          const serviceSnap = (
            await b.runtime.kbService.sourceSnapshots(kbRec)
          ).get(canonicalUri);
          expect(serviceSnap?.sourceId).toBe(s2.id);
          expect(serviceSnap?.version).toBe(hashV2);
          expect(serviceSnap?.revision).toBe("r8-dup-sha-2");

          const scenList = await bApi.get(kb(dKbId, "/scenarios"));
          const scenItem = recs(scenList.items).find(
            (item) => item.path === scenPath,
          )!;
          const scenEv = recs(scenItem.evidence).find(
            (ev) => ev.resource === canonicalUri,
          )!;
          expect(scenEv.sourceId).toBe(s2.id);
          expect(scenEv.currentVersion).toBe(hashV2);
          expect(scenEv.currentRevision).toBe("r8-dup-sha-2");

          const readEv = await bApi.post(
            kb(dKbId, "/scenarios/evidence"),
            { scenario: scenPath, resource: canonicalUri },
            200,
          );
          expect(String(readEv.text)).toContain(
            "Authoritative Beta Rule Synced From Recreated Connection",
          );
          expect(String(readEv.text)).not.toContain(
            "Legacy Alpha Rule Retained From First Connection",
          );

          const resolver =
            await b.runtime.kbService.claimsService.createEvidenceResolver(
              dKbId,
            );
          const resolvedEv = await resolver.resolve(canonicalUri);
          expect(resolvedEv).not.toBeNull();
          expect(resolvedEv!.content).toContain(
            "Authoritative Beta Rule Synced From Recreated Connection",
          );
          expect(resolvedEv!.content).not.toContain(
            "Legacy Alpha Rule Retained From First Connection",
          );
          expect(resolvedEv!.evidence.version).toBe(
            `github-v1:sha256:${hashV2}`,
          );

          const inspectedClaims =
            await b.runtime.kbService.claimsService.inspectPageClaims(
              dKbId,
              claimPage,
            );
          expect(inspectedClaims.issues).toHaveLength(1);
          expect(inspectedClaims.issues[0]!.kind).toBe("stale");
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R8 P1-03: URL resync rotates versioned object keys and recovers consistent hash on stale resolver and legacy unversioned overwrite",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const bodyA =
          "# URL Policy Handbook\n\n## Revision A\n\nInitial Alpha URL Policy Content 301.";
        const bodyB =
          "# URL Policy Handbook\n\n## Revision B\n\nUpdated Beta URL Policy Content 402.";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(bodyA)
          .digest("hex");
        const hashB = new Bun.CryptoHasher("sha256")
          .update(bodyB)
          .digest("hex");
        let activeBody = bodyA;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/policy.md") {
              return new Response(activeBody, {
                status: 200,
                headers: { "Content-Type": "text/markdown; charset=utf-8" },
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r8-p103-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const sourceUrl = `${origin}/policy.md`;
          const uKbId = await bApi.createKb({
            name: "R8 URL Resync KB",
            mode: "hybrid",
            language: "en",
          });

          const created = asRecord(
            (
              await bApi.post(
                kb(uKbId, "/sources"),
                {
                  type: "url",
                  name: "R8 URL Policy",
                  uri: sourceUrl,
                },
                201,
              )
            ).source,
          );
          const srcId = String(created.id);
          const sm = b.runtime.kbService.storageManager;
          const os = sm.objectStore;
          const unversionedKey = sm.sourceObjectKey(uKbId, srcId);
          const docKeyA = String(asRecord(created.metadata).sourceDocObjectKey);
          expect(created.contentHash).toBe(hashA);
          expect(docKeyA).not.toBe(unversionedKey);
          expect(docKeyA.startsWith(`sources/${uKbId}/${srcId}.`)).toBe(true);
          expect(docKeyA.endsWith(".json")).toBe(true);
          expect(await os.exists(docKeyA)).toBe(true);
          expect(await os.exists(unversionedKey)).toBe(false);

          const urlClaimPage = "wiki/url-resync-policy.md";
          await bApi.putPage(
            uKbId,
            urlClaimPage,
            `---\ntitle: URL Policy Summary\ntype: concept\nstatus: draft\nsources:\n  - resource: web://${sourceUrl}\n---\n\n## Rule\n\nTracks URL source content.\n`,
          );
          await bApi.post(kb(uKbId, "/pages/claims"), {
            path: urlClaimPage,
            operations: [
              {
                op: "add",
                statement: "URL policy captures initial Rev A text",
                evidence: [{ resource: `web://${sourceUrl}` }],
              },
            ],
          });

          const staleResolver =
            await b.runtime.kbService.claimsService.createEvidenceResolver(
              uKbId,
            );
          const beforeWeb = await staleResolver.resolve(`web://${sourceUrl}`);
          expect(beforeWeb?.content).toBe(bodyA);
          expect(beforeWeb?.evidence.version).toBe(`web-v1:sha256:${hashA}`);

          activeBody = bodyB;
          const syncRes = await bApi.post(
            kb(uKbId, `/sources/${srcId}/sync`),
            {},
            200,
          );
          const synced = asRecord(syncRes.source);
          const docKeyB = String(asRecord(synced.metadata).sourceDocObjectKey);
          expect(synced.contentHash).toBe(hashB);
          expect(docKeyB).not.toBe(docKeyA);
          expect(docKeyB).not.toBe(unversionedKey);
          expect(docKeyB.startsWith(`sources/${uKbId}/${srcId}.`)).toBe(true);
          expect(await os.exists(docKeyB)).toBe(true);
          expect(await os.exists(docKeyA)).toBe(false);

          const driftIssues = recs(syncRes.driftIssues);
          expect(driftIssues).toHaveLength(1);
          expect(driftIssues[0]!.page).toBe(urlClaimPage);
          expect(driftIssues[0]!.kind).toBe("stale");

          const afterWeb = await staleResolver.resolve(`web://${sourceUrl}`);
          expect(afterWeb).not.toBeNull();
          expect(afterWeb!.content).toBe(bodyB);
          expect(afterWeb!.evidence.version).toBe(`web-v1:sha256:${hashB}`);
          expect(afterWeb!.evidence.version).not.toContain(hashA);

          const afterDoc = await staleResolver.resolve(`doc://${srcId}`);
          expect(afterDoc).not.toBeNull();
          expect(afterDoc!.content).toBe(bodyB);
          expect(afterDoc!.evidence.version).toBe(`doc-v1:sha256:${hashB}`);
          expect(afterDoc!.evidence.version).not.toContain(hashA);

          const legacyId = "src_r8_p103_legacy_unversioned";
          const now = new Date().toISOString();
          const legacySourceRevA = {
            id: legacyId,
            kbId: uKbId,
            type: "url" as const,
            name: "Legacy Unversioned URL",
            uri: `${origin}/legacy.md`,
            status: "ready" as const,
            config: {},
            contentHash: hashA,
            metadata: {},
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          await b.runtime.db.upsertDataSource(legacySourceRevA);
          const legacyKey = await sm.saveSourceDocument(uKbId, {
            sourceId: legacyId,
            markdown: bodyB,
            pages: [{ page_number: 1, text: bodyB }],
            contentHash: hashB,
            uri: `${origin}/legacy.md`,
          });
          expect(legacyKey).toBe(sm.sourceObjectKey(uKbId, legacyId));

          const recovered = await readSourceDocumentWithRetry(
            b.runtime.db,
            sm,
            uKbId,
            legacySourceRevA,
          );
          expect(recovered).not.toBeNull();
          expect(recovered!.document.markdown).toBe(bodyB);
          expect(recovered!.document.contentHash).toBe(hashB);
          expect(recovered!.source.contentHash).toBe(hashB);
          expect(recovered!.source.contentHash).toBe(
            recovered!.document.contentHash,
          );
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R8 P1-04: verifyPage rejects mixed revisions with 409 Conflict under concurrent connector update",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const shaA = "a100000000000000000000000000000000000001";
        const shaB = "b200000000000000000000000000000000000002";
        const markdownA =
          "# Verify Race Guide\n\n## Revision A\n\nVerify Baseline Alpha Content.";
        const markdownB =
          "# Verify Race Guide\n\n## Revision B\n\nVerify Baseline Beta Content.";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(markdownA)
          .digest("hex");
        const hashB = new Bun.CryptoHasher("sha256")
          .update(markdownB)
          .digest("hex");
        let sha = shaA;
        let blobSha = "blob-r8-verify-a";
        let markdown = markdownA;
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r8-verify-race") {
              return Response.json({
                id: 812,
                name: "r8-verify-race",
                full_name: "acme/r8-verify-race",
                default_branch: "main",
                html_url: "https://github.com/acme/r8-verify-race",
              });
            }
            if (p === "/repos/acme/r8-verify-race/commits/main") {
              return Response.json({ sha });
            }
            if (p === `/repos/acme/r8-verify-race/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: [
                  {
                    path: "docs/baseline.md",
                    type: "blob",
                    sha: blobSha,
                    size: Buffer.byteLength(markdown, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/r8-verify-race/contents/docs/baseline.md") {
              return Response.json({
                path: "docs/baseline.md",
                sha: blobSha,
                encoding: "base64",
                content: Buffer.from(markdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        let restoreGetText: (() => void) | null = null;
        try {
          const b = await harness.boot("okfkb-e2e-r8-p104-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;

          const prov = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "github",
              name: "R8 Verify Race Repo",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                baseUrl: origin,
                owner: "acme",
                repo: "r8-verify-race",
                branch: "main",
                pathPrefixes: ["docs"],
                token: "ghp_r8_verify_token",
              },
            },
            202,
          );
          expect(asRecord(prov.operation).status).toBe("completed");
          const vKbId = String(asRecord(prov.kb).id);
          const vConnId = String(asRecord(prov.connection).id);

          const sourcesA = await b.runtime.db.listDataSources(vKbId);
          expect(sourcesA).toHaveLength(1);
          const gitSrcA = sourcesA[0]!;
          const canonicalUri = gitSrcA.uri!;
          const repoUri = canonicalUri.slice(0, canonicalUri.indexOf("@"));
          const docKeyA = String(gitSrcA.metadata.sourceDocObjectKey);
          expect(gitSrcA.contentHash).toBe(hashA);
          expect(gitSrcA.metadata.commitSha).toBe(shaA);

          const domainPath = String(
            asRecord(
              (
                await bApi.post(kb(vKbId, "/domains"), {
                  title: "核验并发域",
                  owner: "平台组",
                  body: "验证并发更新仓库基线时核验接口拒绝混合版本",
                })
              ).page,
            ).path,
          );
          await bApi.post(kb(vKbId, "/pages/verify"), {
            page: domainPath,
            publish: true,
          });
          const stepPath = "wiki/verify-race-step.md";
          await bApi.putPage(
            vKbId,
            stepPath,
            `---\ntitle: 并发核验依据页\ntype: source-summary\nstatus: stable\nsources:\n  - resource: ${canonicalUri}\n---\n\n## 规则\n\n核对仓库基线一致性。\n`,
          );
          const scenPath = String(
            asRecord(
              (
                await bApi.post(kb(vKbId, "/scenarios"), {
                  title: "并发基线核验场景",
                  owner: "平台组",
                  domain: domainPath,
                  body: "## 流程\n\n验证并发更新时拒绝混合基线与证据版本。",
                  questions: [],
                  steps: [
                    {
                      page: stepPath,
                      action: "核对并发核验依据页",
                    },
                  ],
                  repoBaselines: [
                    {
                      repository: repoUri,
                      sourceId: gitSrcA.id,
                      branch: "main",
                      commitSha: shaA,
                    },
                  ],
                })
              ).page,
            ).path,
          );

          sha = shaB;
          blobSha = "blob-r8-verify-b";
          markdown = markdownB;
          const os = b.runtime.kbService.storageManager.objectStore;
          const origGetText = os.getText.bind(os);
          let intercepted = false;
          os.getText = async (key: string) => {
            if (!intercepted && key === docKeyA) {
              intercepted = true;
              const syncB = await bApi.post(
                kb(vKbId, `/sync-connections/${vConnId}/run`),
                {},
                200,
              );
              expect(Number(asRecord(syncB.syncRun).itemsUpdated)).toBe(1);
            }
            return origGetText(key);
          };
          restoreGetText = () => {
            os.getText = origGetText;
          };

          const conflictRes = await bApi.post(
            kb(vKbId, "/pages/verify"),
            { page: scenPath, publish: true },
            409,
          );
          expect(intercepted).toBe(true);
          expect(asRecord(conflictRes.error).code).toBe("conflict");

          const pageAfterConflict = asRecord(
            (await bApi.getPage(vKbId, scenPath)).page,
          );
          expect(pageAfterConflict.status).toBe("draft");
          expect(asArray(pageAfterConflict.verified)).toHaveLength(0);
          const scenAfterConflict = asRecord(pageAfterConflict.scenario);
          expect(scenAfterConflict.inputs).toBeUndefined();
          expect(recs(scenAfterConflict.repoBaselines)[0]!.commitSha).toBe(
            shaA,
          );

          os.getText = origGetText;
          await bApi.post(
            kb(vKbId, "/pages/verify"),
            { page: scenPath, publish: true },
            200,
          );
          const pageAfterRetry = asRecord(
            (await bApi.getPage(vKbId, scenPath)).page,
          );
          expect(pageAfterRetry.status).toBe("stable");
          const scenAfterRetry = asRecord(pageAfterRetry.scenario);
          expect(recs(scenAfterRetry.repoBaselines)[0]!.commitSha).toBe(shaB);
          expect(recs(scenAfterRetry.inputs)[0]!.version).toBe(hashB);
          expect(recs(scenAfterRetry.inputs)[0]!.revision).toBe(shaB);
        } finally {
          restoreGetText?.();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R8 P2-01: upload deduplication rejects stored document with empty or missing contentHash and parses fresh upload",
      { timeout: 30_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r8-p201-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const dKbId = await bApi.createKb({
          name: "R8 Corrupt Dedup Hash KB",
          mode: "hybrid",
          language: "en",
        });
        const sm = b.runtime.kbService.storageManager;
        const os = sm.objectStore;
        const now = new Date().toISOString();

        const freshAlpha =
          "# Fresh Upload Alpha\n\n## Authoritative Rule A\n\nFresh alpha upload content must bypass corrupt empty-hash dedup seed.";
        const hashAlpha = new Bun.CryptoHasher("sha256")
          .update(freshAlpha)
          .digest("hex");
        const seedEmptyId = "src_r8_p201_empty_hash";
        const emptyDocKey = await sm.saveSourceDocument(
          dKbId,
          {
            sourceId: seedEmptyId,
            markdown:
              "# Corrupt Empty Hash Seed\n\nBroken empty-hash content must never be reused.",
            pages: [
              {
                page_number: 1,
                text: "# Corrupt Empty Hash Seed\n\nBroken empty-hash content must never be reused.",
              },
            ],
            contentHash: "",
          },
          "corrupt_empty",
        );
        await b.runtime.db.upsertDataSource({
          id: seedEmptyId,
          kbId: dKbId,
          type: "upload",
          name: "corrupt-empty.md",
          uri: `doc://${seedEmptyId}`,
          status: "ready",
          config: { filename: "corrupt-empty.md" },
          contentHash: hashAlpha,
          metadata: {
            sourceDocObjectKey: emptyDocKey,
            rawSha256: hashAlpha,
            mimeType: "text/markdown",
          },
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        const uploadAlphaRes = await bApi.post(
          kb(dKbId, "/sources"),
          {
            type: "upload",
            name: "fresh-alpha.md",
            filename: "fresh-alpha.md",
            mimeType: "text/markdown",
            content: freshAlpha,
          },
          201,
        );
        const uploadedAlpha = asRecord(uploadAlphaRes.source);
        const uploadedAlphaId = String(uploadedAlpha.id);
        const alphaMeta = asRecord(uploadedAlpha.metadata);
        expect(uploadedAlphaId).not.toBe(seedEmptyId);
        expect(uploadedAlpha.contentHash).toBe(hashAlpha);
        expect(alphaMeta.deduplicatedFrom).toBeUndefined();
        const storedAlphaDoc = await sm.readSourceDocument(
          dKbId,
          uploadedAlphaId,
          String(alphaMeta.sourceDocObjectKey),
        );
        expect(storedAlphaDoc?.contentHash).toBe(hashAlpha);
        expect(storedAlphaDoc?.markdown).toContain(
          "Fresh alpha upload content must bypass corrupt empty-hash dedup seed.",
        );
        expect(storedAlphaDoc?.markdown).not.toContain(
          "Broken empty-hash content must never be reused.",
        );
        const alphaContent = await bApi.get(
          kb(dKbId, `/sources/${uploadedAlphaId}/content`),
        );
        expect(String(alphaContent.markdown)).toContain(
          "Fresh alpha upload content",
        );
        const alphaChunks = await b.runtime.db.listSourceChunks(
          dKbId,
          uploadedAlphaId,
        );
        expect(alphaChunks.map((c) => c.content).join("\n")).toContain(
          "Fresh alpha upload content",
        );

        const freshBeta =
          "# Fresh Upload Beta\n\n## Authoritative Rule B\n\nFresh beta upload content must bypass corrupt missing-hash dedup seed.";
        const hashBeta = new Bun.CryptoHasher("sha256")
          .update(freshBeta)
          .digest("hex");
        const seedMissingId = "src_r8_p201_missing_hash";
        const missingDocKey = sm.sourceObjectKey(
          dKbId,
          seedMissingId,
          "corrupt_missing",
        );
        await os.put(
          missingDocKey,
          JSON.stringify({
            sourceId: seedMissingId,
            markdown:
              "# Corrupt Missing Hash Seed\n\nBroken missing-hash content must never be reused.",
            pages: [
              {
                page_number: 1,
                text: "# Corrupt Missing Hash Seed\n\nBroken missing-hash content must never be reused.",
              },
            ],
          }),
          "application/json",
        );
        await b.runtime.db.upsertDataSource({
          id: seedMissingId,
          kbId: dKbId,
          type: "upload",
          name: "corrupt-missing.md",
          uri: `doc://${seedMissingId}`,
          status: "ready",
          config: { filename: "corrupt-missing.md" },
          contentHash: hashBeta,
          metadata: {
            sourceDocObjectKey: missingDocKey,
            rawSha256: hashBeta,
            mimeType: "text/markdown",
          },
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        const uploadBetaRes = await bApi.post(
          kb(dKbId, "/sources"),
          {
            type: "upload",
            name: "fresh-beta.md",
            filename: "fresh-beta.md",
            mimeType: "text/markdown",
            content: freshBeta,
          },
          201,
        );
        const uploadedBeta = asRecord(uploadBetaRes.source);
        const uploadedBetaId = String(uploadedBeta.id);
        const betaMeta = asRecord(uploadedBeta.metadata);
        expect(uploadedBetaId).not.toBe(seedMissingId);
        expect(uploadedBeta.contentHash).toBe(hashBeta);
        expect(betaMeta.deduplicatedFrom).toBeUndefined();
        const storedBetaDoc = await sm.readSourceDocument(
          dKbId,
          uploadedBetaId,
          String(betaMeta.sourceDocObjectKey),
        );
        expect(storedBetaDoc?.contentHash).toBe(hashBeta);
        expect(storedBetaDoc?.markdown).toContain(
          "Fresh beta upload content must bypass corrupt missing-hash dedup seed.",
        );
        expect(storedBetaDoc?.markdown).not.toContain(
          "Broken missing-hash content must never be reused.",
        );
      },
    );

    test(
      "auto-provisioning R8 P2-02: auto-scenario-ops picks freshest commitSha across incremental repo updates",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const shaV1 = "1111111111111111111111111111111111111111";
        const shaV2 = "2222222222222222222222222222222222222222";
        let sha = shaV1;
        let compareCalled = false;
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/b.md": {
            blobSha: "blob-r8-b-v1",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing version one.\n",
          },
          "docs/a.md": {
            blobSha: "blob-r8-a-v1",
            markdown:
              "# Settlement Ledger\n\n## Posting Rules\n\nSettlement ledger posting rules stay unchanged at v1.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r8-freshest-sha") {
              return Response.json({
                id: 813,
                name: "r8-freshest-sha",
                full_name: "acme/r8-freshest-sha",
                default_branch: "main",
                html_url: "https://github.com/acme/r8-freshest-sha",
              });
            }
            if (p === "/repos/acme/r8-freshest-sha/commits/main") {
              return Response.json({ sha });
            }
            if (
              p === `/repos/acme/r8-freshest-sha/compare/${shaV1}...${shaV2}`
            ) {
              compareCalled = true;
              return Response.json({
                files: [
                  {
                    filename: "docs/b.md",
                    status: "modified",
                    sha: files["docs/b.md"]!.blobSha,
                  },
                ],
              });
            }
            if (p === `/repos/acme/r8-freshest-sha/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: ["docs/b.md", "docs/a.md"].map((filePath) => ({
                  path: filePath,
                  type: "blob",
                  sha: files[filePath]!.blobSha,
                  size: Buffer.byteLength(files[filePath]!.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r8-freshest-sha/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r8-p202-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "R8 Freshest Baseline Repo",
            syncMode: "incremental",
            autoCompile: true,
            autoGenerateScenarios: true,
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "r8-freshest-sha",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_r8_fresh_token",
            },
          };

          const provV1 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          const fKbId = String(asRecord(provV1.kb).id);
          const opV1 = await waitBootOp(String(asRecord(provV1.operation).id));
          expect(opV1.status).toBe("completed");
          expect(asRecord(asRecord(opV1.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV1 = await b.runtime.db.listDataSources(fKbId);
          expect(sourcesV1).toHaveLength(2);
          const aV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/a.md"))!;
          const bV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/b.md"))!;
          expect(aV1.metadata.commitSha).toBe(shaV1);
          expect(bV1.metadata.commitSha).toBe(shaV1);
          expect(sourcesV1[0]!.id).toBe(aV1.id);

          const scenariosV1 = recs(
            (await bApi.get(kb(fKbId, "/scenarios"))).items,
          );
          expect(scenariosV1.length).toBeGreaterThanOrEqual(1);
          expect(recs(scenariosV1[0]!.repoBaselines)[0]!.commitSha).toBe(shaV1);

          await Bun.sleep(30);
          sha = shaV2;
          files["docs/b.md"] = {
            blobSha: "blob-r8-b-v2",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing updated at version two with priority fallback.\n",
          };

          const provV2 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(compareCalled).toBe(true);
          const runV2 = asRecord(provV2.syncRun);
          expect(runV2.syncMode).toBe("incremental");
          expect(Number(runV2.itemsAdded)).toBe(0);
          expect(Number(runV2.itemsUpdated)).toBe(1);
          expect(Number(runV2.itemsSkipped)).toBe(1);

          const opV2 = await waitBootOp(String(asRecord(provV2.operation).id));
          expect(opV2.status).toBe("completed");
          expect(asRecord(asRecord(opV2.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV2 = await b.runtime.db.listDataSources(fKbId);
          const aV2 = sourcesV2.find((s) => s.id === aV1.id)!;
          const bV2 = sourcesV2.find((s) => s.id === bV1.id)!;
          expect(aV2.metadata.commitSha).toBe(shaV1);
          expect(bV2.metadata.commitSha).toBe(shaV2);
          expect(sourcesV2[0]!.id).toBe(aV2.id);
          expect(Date.parse(bV2.lastSyncedAt!)).toBeGreaterThan(
            Date.parse(aV2.lastSyncedAt!),
          );
          expect(Date.parse(bV2.updatedAt)).toBeGreaterThan(
            Date.parse(aV2.updatedAt),
          );

          const scenariosV2 = recs(
            (await bApi.get(kb(fKbId, "/scenarios"))).items,
          );
          expect(scenariosV2.length).toBeGreaterThanOrEqual(1);
          const baselinesV2 = recs(scenariosV2[0]!.repoBaselines);
          expect(baselinesV2.length).toBeGreaterThanOrEqual(1);
          expect(baselinesV2[0]!.commitSha).toBe(shaV2);
          expect(baselinesV2[0]!.commitSha).not.toBe(shaV1);
          expect(baselinesV2[0]!.sourceId).toBe(bV2.id);
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R9 P1-01: concurrent URL syncSource serializes with 409 source_sync_busy without clobbering Rev B",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const bodyA =
          "# Concurrent Sync Policy\n\n## Revision A\n\nRev A Initial Marker baseline guidance.";
        const bodyB =
          "# Concurrent Sync Policy\n\n## Revision B\n\nRev B Concurrent Marker authoritative update.";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(bodyA)
          .digest("hex");
        const hashB = new Bun.CryptoHasher("sha256")
          .update(bodyB)
          .digest("hex");
        let phase: "a" | "b" = "a";
        let syncBRequests = 0;
        let resolveFirstEntered = () => {};
        const firstEntered = new Promise<void>((resolve) => {
          resolveFirstEntered = resolve;
        });
        let releaseFirstFetch = () => {};
        const firstFetchGate = new Promise<void>((resolve) => {
          releaseFirstFetch = resolve;
        });
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/concurrent-sync.md") {
              if (phase === "a") {
                return new Response(bodyA, {
                  status: 200,
                  headers: { "Content-Type": "text/markdown; charset=utf-8" },
                });
              }
              syncBRequests += 1;
              if (syncBRequests === 1) {
                resolveFirstEntered();
                await Promise.race([firstFetchGate, Bun.sleep(5_000)]);
              }
              return new Response(bodyB, {
                status: 200,
                headers: { "Content-Type": "text/markdown; charset=utf-8" },
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r9-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const sourceUrl = `http://127.0.0.1:${up.port}/concurrent-sync.md`;
          const uKbId = await bApi.createKb({
            name: "R9 Concurrent URL Sync KB",
            mode: "hybrid",
            language: "en",
          });

          const created = asRecord(
            (
              await bApi.post(
                kb(uKbId, "/sources"),
                {
                  type: "url",
                  name: "R9 Concurrent URL Policy",
                  uri: sourceUrl,
                },
                201,
              )
            ).source,
          );
          const srcId = String(created.id);
          const docKeyA = String(asRecord(created.metadata).sourceDocObjectKey);
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(created.status).toBe("ready");
          expect(created.contentHash).toBe(hashA);
          expect(await os.exists(docKeyA)).toBe(true);

          phase = "b";
          const req1Promise = bApi.req(kb(uKbId, `/sources/${srcId}/sync`), {
            method: "POST",
            body: {},
          });
          await Promise.race([firstEntered, Bun.sleep(5_000)]);
          expect(syncBRequests).toBe(1);

          const req2 = await bApi.req(kb(uKbId, `/sources/${srcId}/sync`), {
            method: "POST",
            body: {},
          });
          expect(req2.status).toBe(409);
          const req2Err = asRecord(req2.json?.error);
          expect(req2Err.code).toBe("conflict");
          expect(asRecord(req2Err.details).reason).toBe("source_sync_busy");
          expect(syncBRequests).toBe(1);

          releaseFirstFetch();
          const req1 = await req1Promise;
          expect(req1.status).toBe(200);
          const synced = asRecord(req1.json?.source);
          const docKeyB = String(asRecord(synced.metadata).sourceDocObjectKey);
          expect(synced.status).toBe("ready");
          expect(synced.contentHash).toBe(hashB);
          expect(docKeyB).not.toBe(docKeyA);
          expect(await os.exists(docKeyB)).toBe(true);
          expect(await os.exists(docKeyA)).toBe(false);

          const dbSource = await b.runtime.db.getDataSource(uKbId, srcId);
          expect(dbSource).not.toBeNull();
          expect(dbSource!.status).toBe("ready");
          expect(dbSource!.error).toBeUndefined();
          expect(dbSource!.contentHash).toBe(hashB);
          expect(dbSource!.metadata.sourceDocObjectKey).toBe(docKeyB);

          const contentRes = await bApi.get(
            kb(uKbId, `/sources/${srcId}/content`),
          );
          expect(String(contentRes.markdown)).toBe(bodyB);

          const chunks = await b.runtime.db.listSourceChunks(uKbId, srcId);
          expect(chunks.length).toBeGreaterThan(0);
          const combinedChunks = chunks.map((c) => c.content).join("\n");
          expect(combinedChunks).toContain("Rev B Concurrent Marker");
          expect(combinedChunks).not.toContain("Rev A Initial Marker");
        } finally {
          releaseFirstFetch();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R9 P1-02 & P2-01: verifyPage preserves explicit sourceId shaV2 and scenario self-audit emits no false repo_baseline_behind on two-file incremental repo",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const shaV1 = "1111111111111111111111111111111111111111";
        const shaV2 = "2222222222222222222222222222222222222222";
        let sha = shaV1;
        let compareCalled = false;
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/b.md": {
            blobSha: "blob-r9-b-v1",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing version one.\n",
          },
          "docs/a.md": {
            blobSha: "blob-r9-a-v1",
            markdown:
              "# Settlement Ledger\n\n## Posting Rules\n\nSettlement ledger posting rules stay unchanged at v1.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r9-two-file-verify-audit") {
              return Response.json({
                id: 912,
                name: "r9-two-file-verify-audit",
                full_name: "acme/r9-two-file-verify-audit",
                default_branch: "main",
                html_url: "https://github.com/acme/r9-two-file-verify-audit",
              });
            }
            if (p === "/repos/acme/r9-two-file-verify-audit/commits/main") {
              return Response.json({ sha });
            }
            if (
              p ===
              `/repos/acme/r9-two-file-verify-audit/compare/${shaV1}...${shaV2}`
            ) {
              compareCalled = true;
              return Response.json({
                files: [
                  {
                    filename: "docs/b.md",
                    status: "modified",
                    sha: files["docs/b.md"]!.blobSha,
                  },
                ],
              });
            }
            if (p === `/repos/acme/r9-two-file-verify-audit/git/trees/${sha}`) {
              return Response.json({
                sha,
                truncated: false,
                tree: ["docs/b.md", "docs/a.md"].map((filePath) => ({
                  path: filePath,
                  type: "blob",
                  sha: files[filePath]!.blobSha,
                  size: Buffer.byteLength(files[filePath]!.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r9-two-file-verify-audit/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r9-p102-p201-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "R9 Two-File Verify Audit Repo",
            syncMode: "incremental",
            autoCompile: true,
            autoGenerateScenarios: true,
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "r9-two-file-verify-audit",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_r9_twofile_token",
            },
          };

          const provV1 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          const fKbId = String(asRecord(provV1.kb).id);
          const opV1 = await waitBootOp(String(asRecord(provV1.operation).id));
          expect(opV1.status).toBe("completed");
          expect(asRecord(asRecord(opV1.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV1 = await b.runtime.db.listDataSources(fKbId);
          expect(sourcesV1).toHaveLength(2);
          const aV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/a.md"))!;
          const bV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/b.md"))!;
          expect(sourcesV1[0]!.id).toBe(aV1.id);

          await Bun.sleep(30);
          sha = shaV2;
          files["docs/b.md"] = {
            blobSha: "blob-r9-b-v2",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing updated at version two with priority fallback.\n",
          };

          const provV2 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(compareCalled).toBe(true);
          const opV2 = await waitBootOp(String(asRecord(provV2.operation).id));
          expect(opV2.status).toBe("completed");
          expect(asRecord(asRecord(opV2.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV2 = await b.runtime.db.listDataSources(fKbId);
          const aV2 = sourcesV2.find((s) => s.id === aV1.id)!;
          const bV2 = sourcesV2.find((s) => s.id === bV1.id)!;
          expect(sourcesV2[0]!.id).toBe(aV2.id);
          expect(aV2.metadata.commitSha).toBe(shaV1);
          expect(bV2.metadata.commitSha).toBe(shaV2);

          const scenariosV2 = recs(
            (await bApi.get(kb(fKbId, "/scenarios"))).items,
          );
          expect(scenariosV2.length).toBeGreaterThanOrEqual(1);
          const targetScenario = scenariosV2[0]!;
          const scenPath = String(targetScenario.path);
          const baselinesV2 = recs(targetScenario.repoBaselines);
          expect(baselinesV2.length).toBeGreaterThanOrEqual(1);
          expect(baselinesV2[0]!.sourceId).toBe(bV2.id);
          expect(baselinesV2[0]!.commitSha).toBe(shaV2);

          const auditBefore = await bApi.post(
            kb(fKbId, "/scenarios/audit"),
            {
              mode: "full_self_audit",
              autoPropose: false,
              escalateGaps: false,
            },
            200,
          );
          expect(
            Number(asRecord(auditBefore.summary).scannedScenarios),
          ).toBeGreaterThanOrEqual(1);
          expect(
            recs(auditBefore.findings).filter(
              (f) => f.kind === "repo_baseline_behind",
            ),
          ).toEqual([]);

          const domainPath = String(targetScenario.domainPath);
          await bApi.post(
            kb(fKbId, "/pages/verify"),
            { page: domainPath, publish: true },
            200,
          );
          await recs(targetScenario.steps)
            .filter((step) => step.state === "draft")
            .map((step) => String(step.page))
            .reduce<Promise<void>>(
              (chain, stepPage) =>
                chain.then(async () => {
                  await bApi.post(
                    kb(fKbId, "/pages/verify"),
                    { page: stepPage, publish: true },
                    200,
                  );
                }),
              Promise.resolve(),
            );

          const verifiedRes = await bApi.post(
            kb(fKbId, "/pages/verify"),
            { page: scenPath, publish: true },
            200,
          );
          expect(verifiedRes.page).toBe(scenPath);

          const persistedPage = asRecord(
            (await bApi.getPage(fKbId, scenPath)).page,
          );
          expect(persistedPage.status).toBe("stable");
          const persistedBaselines = recs(
            asRecord(persistedPage.scenario).repoBaselines,
          );
          expect(persistedBaselines.length).toBeGreaterThanOrEqual(1);
          expect(persistedBaselines[0]!.sourceId).toBe(bV2.id);
          expect(persistedBaselines[0]!.commitSha).toBe(shaV2);
          expect(persistedBaselines[0]!.commitSha).not.toBe(shaV1);

          const repoUri = String(baselinesV2[0]!.repository);
          const firstStepPage = String(recs(targetScenario.steps)[0]!.page);
          const fallbackScenPath = String(
            asRecord(
              (
                await bApi.post(kb(fKbId, "/scenarios"), {
                  title: "R9 Fallback Freshest Baseline Scenario",
                  owner: "platform",
                  domain: domainPath,
                  body: "## Flow\n\nVerifies baseline resolution when sourceId is omitted.",
                  questions: [],
                  steps: [
                    { page: firstStepPage, action: "Check routing step" },
                  ],
                  repoBaselines: [
                    {
                      repository: repoUri,
                      branch: "main",
                      commitSha: shaV1,
                    },
                  ],
                })
              ).page,
            ).path,
          );
          const verifiedFallbackRes = await bApi.post(
            kb(fKbId, "/pages/verify"),
            { page: fallbackScenPath, publish: true },
            200,
          );
          expect(verifiedFallbackRes.page).toBe(fallbackScenPath);
          const verifiedFallback = asRecord(
            (await bApi.getPage(fKbId, fallbackScenPath)).page,
          );
          expect(verifiedFallback.status).toBe("stable");
          const fallbackBaselines = recs(
            asRecord(verifiedFallback.scenario).repoBaselines,
          );
          expect(fallbackBaselines[0]!.sourceId).toBe(bV2.id);
          expect(fallbackBaselines[0]!.commitSha).toBe(shaV2);

          const auditAfter = await bApi.post(
            kb(fKbId, "/scenarios/audit"),
            {
              mode: "full_self_audit",
              autoPropose: false,
              escalateGaps: false,
            },
            200,
          );
          expect(
            Number(asRecord(auditAfter.summary).scannedScenarios),
          ).toBeGreaterThanOrEqual(2);
          expect(
            recs(auditAfter.findings).filter(
              (f) => f.kind === "repo_baseline_behind",
            ),
          ).toEqual([]);
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R9 P1-03: ClaimsService repository root preference aligns with snapshotSources for duplicate local git checkouts",
      { timeout: 30_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r9-p103-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const rKbId = await bApi.createKb({
          name: "R9 Local Git Root Preference KB",
          mode: "hybrid",
          language: "en",
        });

        const reposDir = harness.tmpDir("okfkb-r9-p103-checkouts-");
        const checkoutS1 = path.join(reposDir, "checkout-s1");
        const checkoutS2 = path.join(reposDir, "checkout-s2");
        const relFile = "src/settlement.ts";
        const contentV1 =
          "export const SETTLEMENT_WINDOW = 'T+1-older-checkout-v1';\n";
        const contentV2 =
          "export const SETTLEMENT_WINDOW = 'T+0-preferred-checkout-v2';\n";
        const hashV1 = new Bun.CryptoHasher("sha256")
          .update(contentV1)
          .digest("hex");
        const hashV2 = new Bun.CryptoHasher("sha256")
          .update(contentV2)
          .digest("hex");
        await Bun.write(path.join(checkoutS1, relFile), contentV2);
        await Bun.write(path.join(checkoutS2, relFile), contentV1);

        const sameRepoUri = "https://github.com/acme/r9-shared-local-checkout";
        const shaV1 = "1111111111111111111111111111111111111111";
        const shaV2 = "2222222222222222222222222222222222222222";
        const s1 = {
          id: "src_r9_p103_older_created_newer_updated",
          kbId: rKbId,
          type: "git" as const,
          name: "r9-shared-local-checkout-s1",
          uri: sameRepoUri,
          status: "ready" as const,
          config: { repoUrl: sameRepoUri, branch: "main" },
          contentHash: hashV2,
          metadata: {
            repoRoot: checkoutS1,
            files: [relFile],
            commitSha: shaV2,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        };
        const s2 = {
          id: "src_r9_p103_newer_created_older_updated",
          kbId: rKbId,
          type: "git" as const,
          name: "r9-shared-local-checkout-s2",
          uri: sameRepoUri,
          status: "ready" as const,
          config: { repoUrl: sameRepoUri, branch: "main" },
          contentHash: hashV1,
          metadata: {
            repoRoot: checkoutS2,
            files: [relFile],
            commitSha: shaV1,
          },
          lastSyncedAt: "2026-01-01T12:00:00.000Z",
          createdAt: "2026-01-01T12:00:00.000Z",
          updatedAt: "2026-01-01T12:00:00.000Z",
        };
        await b.runtime.db.upsertDataSource(s1);
        await b.runtime.db.upsertDataSource(s2);

        const listed = await b.runtime.db.listDataSources(rKbId);
        expect(listed.map((src) => src.id)).toEqual([s2.id, s1.id]);

        const repoResource = `repo://${relFile}`;
        const repoSnap = snapshotSources(listed).get(repoResource);
        expect(repoSnap).toBeDefined();
        expect(repoSnap!.sourceId).toBe(s1.id);
        expect(repoSnap!.version).toBe(hashV2);
        expect(repoSnap!.revision).toBe(shaV2);

        const resolver =
          await b.runtime.kbService.claimsService.createEvidenceResolver(rKbId);
        const resolved = await resolver.resolve(repoResource);
        expect(resolved).not.toBeNull();
        expect(resolved!.content).toBe(contentV2);
        expect(resolved!.evidence.version).toBe(
          `repo-file-v1:sha256:${hashV2}`,
        );
        expect(resolved!.content).not.toBe(contentV1);
        expect(resolved!.evidence.version).not.toContain(hashV1);

        const claimPage = "wiki/r9-p103-repo-claim.md";
        await bApi.putPage(
          rKbId,
          claimPage,
          `---\ntitle: Local Checkout Claim\ntype: concept\nstatus: draft\nsources:\n  - resource: ${repoResource}\n---\n\n## Settlement Window\n\nUses preferred checkout S1.\n`,
        );
        await bApi.post(kb(rKbId, "/pages/claims"), {
          path: claimPage,
          operations: [
            {
              op: "add",
              statement: "Settlement window comes from preferred checkout S1",
              evidence: [{ resource: repoResource }],
            },
          ],
        });
        const storedClaims = await b.runtime.db.getPageClaims(rKbId, claimPage);
        expect(storedClaims?.claims[0]?.evidence[0]?.version).toBe(
          `repo-file-v1:sha256:${hashV2}`,
        );
        const inspected =
          await b.runtime.kbService.claimsService.inspectPageClaims(
            rKbId,
            claimPage,
          );
        expect(inspected.issues).toEqual([]);
      },
    );

    test(
      "auto-provisioning R9 P2-02: corrupt empty or missing doc.contentHash triggers claims drift detection without stale DB hash fallback",
      { timeout: 30_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r9-p202-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const cKbId = await bApi.createKb({
          name: "R9 Corrupt ContentHash Drift KB",
          mode: "hybrid",
          language: "en",
        });
        const sm = b.runtime.kbService.storageManager;
        const os = sm.objectStore;
        const cs = b.runtime.kbService.claimsService;
        const now = new Date().toISOString();

        const docRevA =
          "# Document Policy\n\n## Baseline\n\nDocument Rev A authoritative text.";
        const docTampered =
          "# Document Policy\n\n## Baseline\n\nDocument tampered text with empty contentHash.";
        const docHashA = new Bun.CryptoHasher("sha256")
          .update(docRevA)
          .digest("hex");
        const docTamperedHash = new Bun.CryptoHasher("sha256")
          .update(docTampered)
          .digest("hex");

        const uploaded = asRecord(
          (
            await bApi.post(
              kb(cKbId, "/sources"),
              {
                type: "upload",
                name: "r9-doc.md",
                filename: "r9-doc.md",
                mimeType: "text/markdown",
                content: docRevA,
              },
              201,
            )
          ).source,
        );
        const docSrcId = String(uploaded.id);
        const docKey = String(asRecord(uploaded.metadata).sourceDocObjectKey);
        expect(uploaded.contentHash).toBe(docHashA);

        const docPage = "wiki/r9-p202-doc-claim.md";
        await bApi.putPage(
          cKbId,
          docPage,
          `---\ntitle: Doc Claim\ntype: concept\nstatus: draft\nsources:\n  - resource: doc://${docSrcId}\n---\n\n## Rule\n\nPins doc Rev A.\n`,
        );
        await bApi.post(kb(cKbId, "/pages/claims"), {
          path: docPage,
          operations: [
            {
              op: "add",
              statement: "Doc source matches Rev A",
              evidence: [{ resource: `doc://${docSrcId}` }],
            },
          ],
        });
        expect((await cs.inspectPageClaims(cKbId, docPage)).issues).toEqual([]);

        await os.put(
          docKey,
          JSON.stringify({
            sourceId: docSrcId,
            markdown: docTampered,
            pages: [{ page_number: 1, text: docTampered }],
            contentHash: "",
          }),
          "application/json",
        );

        const dbDocSrc = (await b.runtime.db.getDataSource(cKbId, docSrcId))!;
        expect(dbDocSrc.contentHash).toBe(docHashA);
        const retryEmpty = await readSourceDocumentWithRetry(
          b.runtime.db,
          sm,
          cKbId,
          dbDocSrc,
        );
        expect(retryEmpty).not.toBeNull();
        expect(retryEmpty!.document.markdown).toBe(docTampered);
        expect(retryEmpty!.source.contentHash).toBeUndefined();

        const emptyInspect = await cs.inspectPageClaims(cKbId, docPage);
        expect(emptyInspect.issues).toHaveLength(1);
        expect(emptyInspect.issues[0]!.kind).toBe("stale");
        expect(emptyInspect.claims[0]!.issue?.kind).toBe("stale");

        const docResolver = await cs.createEvidenceResolver(cKbId);
        const resolvedDoc = await docResolver.resolve(`doc://${docSrcId}`);
        expect(resolvedDoc?.content).toBe(docTampered);
        expect(resolvedDoc?.evidence.version).toBe(
          `doc-v1:sha256:${docTamperedHash}`,
        );
        expect(resolvedDoc?.evidence.version).not.toContain(docHashA);

        const webRevA =
          "# Web Policy\n\n## Baseline\n\nWeb Rev A authoritative text.";
        const webTampered =
          "# Web Policy\n\n## Baseline\n\nWeb tampered text with omitted contentHash.";
        const webHashA = new Bun.CryptoHasher("sha256")
          .update(webRevA)
          .digest("hex");
        const webTamperedHash = new Bun.CryptoHasher("sha256")
          .update(webTampered)
          .digest("hex");
        const webSrcId = "src_r9_p202_web_omitted";
        const webUri = "https://example.test/r9-p202-policy.md";
        const webDocKey = await sm.saveSourceDocument(
          cKbId,
          {
            sourceId: webSrcId,
            markdown: webRevA,
            pages: [{ page_number: 1, text: webRevA }],
            contentHash: webHashA,
            uri: webUri,
          },
          "web_rev_a",
        );
        await b.runtime.db.upsertDataSource({
          id: webSrcId,
          kbId: cKbId,
          type: "url",
          name: "r9-web-policy",
          uri: webUri,
          status: "ready",
          config: {},
          contentHash: webHashA,
          metadata: { sourceDocObjectKey: webDocKey },
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        const webPage = "wiki/r9-p202-web-claim.md";
        await bApi.putPage(
          cKbId,
          webPage,
          `---\ntitle: Web Claim\ntype: concept\nstatus: draft\nsources:\n  - resource: web://${webUri}\n---\n\n## Rule\n\nPins web Rev A.\n`,
        );
        await bApi.post(kb(cKbId, "/pages/claims"), {
          path: webPage,
          operations: [
            {
              op: "add",
              statement: "Web source matches Rev A",
              evidence: [{ resource: `web://${webUri}` }],
            },
          ],
        });
        expect((await cs.inspectPageClaims(cKbId, webPage)).issues).toEqual([]);

        await os.put(
          webDocKey,
          JSON.stringify({
            sourceId: webSrcId,
            markdown: webTampered,
            pages: [{ page_number: 1, text: webTampered }],
            uri: webUri,
          }),
          "application/json",
        );

        const dbWebSrc = (await b.runtime.db.getDataSource(cKbId, webSrcId))!;
        const retryOmitted = await readSourceDocumentWithRetry(
          b.runtime.db,
          sm,
          cKbId,
          dbWebSrc,
        );
        expect(retryOmitted).not.toBeNull();
        expect(retryOmitted!.document.markdown).toBe(webTampered);
        expect(retryOmitted!.source.contentHash).toBeUndefined();

        const webInspect = await cs.inspectPageClaims(cKbId, webPage);
        expect(webInspect.issues).toHaveLength(1);
        expect(webInspect.issues[0]!.kind).toBe("stale");
        expect(webInspect.claims[0]!.issue?.kind).toBe("stale");

        const webResolver = await cs.createEvidenceResolver(cKbId);
        const resolvedWeb = await webResolver.resolve(`web://${webUri}`);
        expect(resolvedWeb?.content).toBe(webTampered);
        expect(resolvedWeb?.evidence.version).toBe(
          `web-v1:sha256:${webTamperedHash}`,
        );
        expect(resolvedWeb?.evidence.version).not.toContain(webHashA);

        const extRevA =
          "# External Policy\n\n## Baseline\n\nExternal Rev A authoritative text.";
        const extTampered =
          "# External Policy\n\n## Baseline\n\nExternal tampered text with whitespace contentHash.";
        const extHashA = new Bun.CryptoHasher("sha256")
          .update(extRevA)
          .digest("hex");
        const extTamperedHash = new Bun.CryptoHasher("sha256")
          .update(extTampered)
          .digest("hex");
        const extSrcId = "src_r9_p202_ext_blank";
        const extUri = "github://acme/r9-p202@main/docs/policy.md";
        const extDocKey = await sm.saveSourceDocument(
          cKbId,
          {
            sourceId: extSrcId,
            markdown: extRevA,
            pages: [{ page_number: 1, text: extRevA }],
            contentHash: extHashA,
            uri: extUri,
          },
          "ext_rev_a",
        );
        await b.runtime.db.upsertDataSource({
          id: extSrcId,
          kbId: cKbId,
          type: "git",
          name: "policy.md",
          uri: extUri,
          status: "ready",
          config: {},
          contentHash: extHashA,
          metadata: {
            externalUri: extUri,
            sourceDocObjectKey: extDocKey,
          },
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        const extPage = "wiki/r9-p202-ext-claim.md";
        await bApi.putPage(
          cKbId,
          extPage,
          `---\ntitle: External Claim\ntype: concept\nstatus: draft\nsources:\n  - resource: ${extUri}\n---\n\n## Rule\n\nPins external Rev A.\n`,
        );
        await bApi.post(kb(cKbId, "/pages/claims"), {
          path: extPage,
          operations: [
            {
              op: "add",
              statement: "External source matches Rev A",
              evidence: [{ resource: extUri }],
            },
          ],
        });
        expect((await cs.inspectPageClaims(cKbId, extPage)).issues).toEqual([]);

        await os.put(
          extDocKey,
          JSON.stringify({
            sourceId: extSrcId,
            markdown: extTampered,
            pages: [{ page_number: 1, text: extTampered }],
            contentHash: "   ",
            uri: extUri,
          }),
          "application/json",
        );

        const dbExtSrc = (await b.runtime.db.getDataSource(cKbId, extSrcId))!;
        const retryBlank = await readSourceDocumentWithRetry(
          b.runtime.db,
          sm,
          cKbId,
          dbExtSrc,
        );
        expect(retryBlank).not.toBeNull();
        expect(retryBlank!.document.markdown).toBe(extTampered);
        expect(retryBlank!.source.contentHash).toBeUndefined();

        const extInspect = await cs.inspectPageClaims(cKbId, extPage);
        expect(extInspect.issues).toHaveLength(1);
        expect(extInspect.issues[0]!.kind).toBe("stale");
        expect(extInspect.claims[0]!.issue?.kind).toBe("stale");

        const extResolver = await cs.createEvidenceResolver(cKbId);
        const resolvedExt = await extResolver.resolve(extUri);
        expect(resolvedExt?.content).toBe(extTampered);
        expect(resolvedExt?.evidence.version).toBe(
          `github-v1:sha256:${extTamperedHash}`,
        );
        expect(resolvedExt?.evidence.version).not.toContain(extHashA);
      },
    );

    test(
      "auto-provisioning R10 P1-01: deleteSource serializes with in-flight URL syncSource returning 409 source_sync_busy and subsequent delete prevents resurrection",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const bodyA =
          "# Delete Sync Race\n\n## Revision A\n\nRev A Delete Race Baseline.";
        const bodyB =
          "# Delete Sync Race\n\n## Revision B\n\nRev B Delete Race Updated.";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(bodyA)
          .digest("hex");
        const hashB = new Bun.CryptoHasher("sha256")
          .update(bodyB)
          .digest("hex");
        let phase: "a" | "b" = "a";
        let syncBRequests = 0;
        let resolveSyncEntered = () => {};
        const syncEntered = new Promise<void>((resolve) => {
          resolveSyncEntered = resolve;
        });
        let releaseSyncFetch = () => {};
        const syncFetchGate = new Promise<void>((resolve) => {
          releaseSyncFetch = resolve;
        });
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/r10-delete-race.md") {
              if (phase === "a") {
                return new Response(bodyA, {
                  status: 200,
                  headers: { "Content-Type": "text/markdown; charset=utf-8" },
                });
              }
              syncBRequests += 1;
              if (syncBRequests === 1) {
                resolveSyncEntered();
                await Promise.race([syncFetchGate, Bun.sleep(5_000)]);
              }
              return new Response(bodyB, {
                status: 200,
                headers: { "Content-Type": "text/markdown; charset=utf-8" },
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r10-p101-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const sourceUrl = `http://127.0.0.1:${up.port}/r10-delete-race.md`;
          const uKbId = await bApi.createKb({
            name: "R10 Delete Sync Race KB",
            mode: "hybrid",
            language: "en",
          });

          const created = asRecord(
            (
              await bApi.post(
                kb(uKbId, "/sources"),
                {
                  type: "url",
                  name: "R10 Delete Race Policy",
                  uri: sourceUrl,
                },
                201,
              )
            ).source,
          );
          const srcId = String(created.id);
          const docKeyA = String(asRecord(created.metadata).sourceDocObjectKey);
          const os = b.runtime.kbService.storageManager.objectStore;
          expect(created.status).toBe("ready");
          expect(created.contentHash).toBe(hashA);
          expect(await os.exists(docKeyA)).toBe(true);

          phase = "b";
          const syncPromise = bApi.req(kb(uKbId, `/sources/${srcId}/sync`), {
            method: "POST",
            body: {},
          });
          await Promise.race([syncEntered, Bun.sleep(5_000)]);
          expect(syncBRequests).toBe(1);

          const delBusy = await bApi.req(kb(uKbId, `/sources/${srcId}`), {
            method: "DELETE",
          });
          expect(delBusy.status).toBe(409);
          const delBusyErr = asRecord(delBusy.json?.error);
          expect(delBusyErr.code).toBe("conflict");
          expect(asRecord(delBusyErr.details).reason).toBe("source_sync_busy");
          expect(await b.runtime.db.getDataSource(uKbId, srcId)).not.toBeNull();

          releaseSyncFetch();
          const syncRes = await syncPromise;
          expect(syncRes.status).toBe(200);
          const synced = asRecord(syncRes.json?.source);
          const docKeyB = String(asRecord(synced.metadata).sourceDocObjectKey);
          expect(synced.status).toBe("ready");
          expect(synced.contentHash).toBe(hashB);
          expect(docKeyB).not.toBe(docKeyA);
          expect(await os.exists(docKeyB)).toBe(true);
          expect(await os.exists(docKeyA)).toBe(false);
          expect(
            String(
              (await bApi.get(kb(uKbId, `/sources/${srcId}/content`))).markdown,
            ),
          ).toBe(bodyB);

          const delDone = await bApi.req(kb(uKbId, `/sources/${srcId}`), {
            method: "DELETE",
          });
          expect([200, 204]).toContain(delDone.status);
          expect(await b.runtime.db.getDataSource(uKbId, srcId)).toBeNull();
          expect(await os.exists(docKeyB)).toBe(false);

          const syncAfterDelete = await bApi.req(
            kb(uKbId, `/sources/${srcId}/sync`),
            {
              method: "POST",
              body: {},
            },
          );
          expect(syncAfterDelete.status).toBe(404);
          expect(syncBRequests).toBe(1);
          expect(await b.runtime.db.getDataSource(uKbId, srcId)).toBeNull();
          expect(
            (await b.runtime.db.listDataSources(uKbId)).some(
              (src) => src.id === srcId,
            ),
          ).toBe(false);
        } finally {
          releaseSyncFetch();
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R10 P1-02: slash-containing Git branches release/v1 and release/v2 stay isolated across loadKbRepoFiles, autoGenerateScenariosForKb, and scenario audit",
      { timeout: 30_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r10-p102-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const brKbId = await bApi.createKb({
          name: "R10 Slash Branch Isolation KB",
          mode: "hybrid",
          language: "en",
        });
        const sm = b.runtime.kbService.storageManager;
        const repoUri = "github://acme/branch-repo";
        const uriR1 = `${repoUri}@release/v1/docs/rules.md`;
        const uriR2 = `${repoUri}@release/v2/docs/rules.md`;
        const mdR1 =
          "# Release V1 Rules\n\n## Settlement Limit\n\nRelease v1 enforces a 1000 USD daily clearing limit.\n";
        const mdR2 =
          "# Release V2 Rules\n\n## Settlement Limit\n\nRelease v2 raises the daily clearing limit to 5000 USD.\n";
        const hashR1 = new Bun.CryptoHasher("sha256")
          .update(mdR1)
          .digest("hex");
        const hashR2 = new Bun.CryptoHasher("sha256")
          .update(mdR2)
          .digest("hex");
        const srcR1Id = "src_r10_p102_release_v1";
        const srcR2Id = "src_r10_p102_release_v2";
        const keyR1 = await sm.saveSourceDocument(
          brKbId,
          {
            sourceId: srcR1Id,
            markdown: mdR1,
            pages: [{ page_number: 1, text: mdR1 }],
            contentHash: hashR1,
            uri: uriR1,
          },
          "r10_branch_r1",
        );
        const keyR2 = await sm.saveSourceDocument(
          brKbId,
          {
            sourceId: srcR2Id,
            markdown: mdR2,
            pages: [{ page_number: 1, text: mdR2 }],
            contentHash: hashR2,
            uri: uriR2,
          },
          "r10_branch_r2",
        );
        await b.runtime.db.upsertDataSource({
          id: srcR1Id,
          kbId: brKbId,
          type: "git",
          name: "rules.md",
          uri: uriR1,
          status: "ready",
          config: { branch: "release/v1" },
          contentHash: hashR1,
          metadata: {
            externalUri: uriR1,
            branch: "release/v1",
            path: "docs/rules.md",
            commitSha: "sha_r1",
            sourceDocObjectKey: keyR1,
          },
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: srcR2Id,
          kbId: brKbId,
          type: "git",
          name: "rules.md",
          uri: uriR2,
          status: "ready",
          config: { branch: "release/v2" },
          contentHash: hashR2,
          metadata: {
            externalUri: uriR2,
            branch: "release/v2",
            path: "docs/rules.md",
            commitSha: "sha_r2",
            sourceDocObjectKey: keyR2,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const sources = await b.runtime.db.listDataSources(brKbId);
        const loaded = await loadKbRepoFiles(
          b.runtime.kbService,
          brKbId,
          sources,
        );
        expect(loaded.repos).toHaveLength(2);
        expect(loaded.repos.some((r) => r.branch === "release")).toBe(false);
        const repoR1 = loaded.repos.find((r) => r.branch === "release/v1");
        const repoR2 = loaded.repos.find((r) => r.branch === "release/v2");
        expect(repoR1).toMatchObject({
          sourceId: srcR1Id,
          repository: repoUri,
          branch: "release/v1",
          commitSha: "sha_r1",
        });
        expect(repoR2).toMatchObject({
          sourceId: srcR2Id,
          repository: repoUri,
          branch: "release/v2",
          commitSha: "sha_r2",
        });

        expect(loaded.repoFiles).toHaveLength(2);
        const fileR1 = loaded.repoFiles.find((f) => f.sourceId === srcR1Id);
        const fileR2 = loaded.repoFiles.find((f) => f.sourceId === srcR2Id);
        expect(fileR1).toMatchObject({
          repository: repoUri,
          branch: "release/v1",
          path: "docs/rules.md",
          commitSha: "sha_r1",
        });
        expect(fileR2).toMatchObject({
          repository: repoUri,
          branch: "release/v2",
          path: "docs/rules.md",
          commitSha: "sha_r2",
        });
        expect(fileR1!.path.startsWith("v1/")).toBe(false);
        expect(fileR2!.path.startsWith("v2/")).toBe(false);

        const pageV1 = "wiki/release-v1/rules.md";
        const pageV2 = "wiki/release-v2/rules.md";
        await bApi.putPage(
          brKbId,
          pageV1,
          `---\ntitle: Release V1 Clearing Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriR1}\n---\n\n# Release V1 Clearing Rules\n\nApplies release/v1 clearing rules.\n`,
        );
        await bApi.putPage(
          brKbId,
          pageV2,
          `---\ntitle: Release V2 Clearing Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriR2}\n---\n\n# Release V2 Clearing Rules\n\nApplies release/v2 clearing rules.\n`,
        );

        const kbObj = (await b.runtime.db.getKnowledgeBase(brKbId))!;
        const actor = workspaceSystemPrincipal(
          kbObj.workspaceId,
          "okf-kb/r10-branch-e2e",
        );
        const gen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          actor,
          kbObj,
          "rev_r10_slash_branches",
        );
        expect(gen.failedWriteCount).toBe(0);
        expect(gen.generatedScenarioCount).toBe(2);

        const scenarios = recs(
          (await bApi.get(kb(brKbId, "/scenarios"))).items,
        );
        expect(scenarios).toHaveLength(2);
        const scenV1 = scenarios.find((item) =>
          recs(item.steps).some((st) => st.page === pageV1),
        );
        const scenV2 = scenarios.find((item) =>
          recs(item.steps).some((st) => st.page === pageV2),
        );
        expect(scenV1).toBeDefined();
        expect(scenV2).toBeDefined();

        const baseV1 = recs(scenV1!.repoBaselines);
        const baseV2 = recs(scenV2!.repoBaselines);
        expect(baseV1).toHaveLength(1);
        expect(baseV1[0]).toMatchObject({
          repository: repoUri,
          sourceId: srcR1Id,
          branch: "release/v1",
          commitSha: "sha_r1",
        });
        expect(baseV2).toHaveLength(1);
        expect(baseV2[0]).toMatchObject({
          repository: repoUri,
          sourceId: srcR2Id,
          branch: "release/v2",
          commitSha: "sha_r2",
        });
        expect(
          [...baseV1, ...baseV2].some((base) => base.branch === "release"),
        ).toBe(false);

        await bApi.post(kb(brKbId, "/scenarios"), {
          title: "R10 Branch V1 Explicit Baseline Without SourceId",
          owner: "platform",
          domain: String(scenV1!.domainPath),
          body: "## Flow\n\nVerifies release/v1 baseline matching without sourceId.\n",
          questions: [],
          steps: [{ page: pageV1, action: "Apply release/v1 rules" }],
          repoBaselines: [
            {
              repository: repoUri,
              branch: "release/v1",
              commitSha: "sha_r1",
            },
          ],
        });

        const auditRes = await bApi.post(
          kb(brKbId, "/scenarios/audit"),
          {
            mode: "full_self_audit",
            autoPropose: false,
            escalateGaps: false,
          },
          200,
        );
        expect(
          Number(asRecord(auditRes.summary).scannedScenarios),
        ).toBeGreaterThanOrEqual(3);
        expect(
          recs(auditRes.findings).filter(
            (f) => f.kind === "repo_baseline_behind",
          ),
        ).toEqual([]);
      },
    );

    test(
      "auto-provisioning R10 P1-03: ClaimsService respects metadata.files manifest and never reads excluded files from newer local git checkouts",
      { timeout: 30_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r10-p103-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const mKbId = await bApi.createKb({
          name: "R10 Manifest Checkout Isolation KB",
          mode: "hybrid",
          language: "en",
        });

        const reposDir = harness.tmpDir("okfkb-r10-p103-checkouts-");
        const dir1 = path.join(reposDir, "checkout-s1");
        const dir2 = path.join(reposDir, "checkout-s2");
        const contentA = "# Only A\n\nManifested only in newer checkout S1.\n";
        const staleBOnDir1 =
          "# Stale B In S1\n\nExcluded from S1 manifest and must never be read.\n";
        const excludedOnlyOnDir1 =
          "# Excluded Unlisted\n\nNot listed in any checkout manifest.\n";
        const realBOnDir2 =
          "# Authoritative B In S2\n\nManifested in older checkout S2.\n";
        const hashA = new Bun.CryptoHasher("sha256")
          .update(contentA)
          .digest("hex");
        const hashStaleB = new Bun.CryptoHasher("sha256")
          .update(staleBOnDir1)
          .digest("hex");
        const hashRealB = new Bun.CryptoHasher("sha256")
          .update(realBOnDir2)
          .digest("hex");

        await Bun.write(path.join(dir1, "docs/only-a.md"), contentA);
        await Bun.write(path.join(dir1, "docs/b.md"), staleBOnDir1);
        await Bun.write(
          path.join(dir1, "docs/excluded.md"),
          excludedOnlyOnDir1,
        );
        await Bun.write(path.join(dir2, "docs/b.md"), realBOnDir2);

        const sameRepoUri = "https://github.com/acme/r10-manifest-checkouts";
        const shaS1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        const shaS2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const s1 = {
          id: "src_r10_p103_newer_s1",
          kbId: mKbId,
          type: "git" as const,
          name: "r10-manifest-s1",
          uri: sameRepoUri,
          status: "ready" as const,
          config: { repoUrl: sameRepoUri, branch: "main" },
          contentHash: hashA,
          metadata: {
            repoRoot: dir1,
            files: ["docs/only-a.md"],
            commitSha: shaS1,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        };
        const s2 = {
          id: "src_r10_p103_older_s2",
          kbId: mKbId,
          type: "git" as const,
          name: "r10-manifest-s2",
          uri: sameRepoUri,
          status: "ready" as const,
          config: { repoUrl: sameRepoUri, branch: "main" },
          contentHash: hashRealB,
          metadata: {
            repoRoot: dir2,
            files: ["docs/b.md"],
            commitSha: shaS2,
          },
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
        await b.runtime.db.upsertDataSource(s2);
        await b.runtime.db.upsertDataSource(s1);

        const listed = await b.runtime.db.listDataSources(mKbId);
        expect(listed.map((src) => src.id)).toEqual([s1.id, s2.id]);

        const snaps = snapshotSources(listed);
        const snapB = snaps.get("repo://docs/b.md");
        expect(snapB).toBeDefined();
        expect(snapB!.sourceId).toBe(s2.id);
        expect(snapB!.version).toBe(hashRealB);
        expect(snapB!.revision).toBe(shaS2);
        expect(snaps.get("repo://docs/only-a.md")?.sourceId).toBe(s1.id);
        expect(snaps.get("repo://docs/excluded.md")).toBeUndefined();

        const resolver =
          await b.runtime.kbService.claimsService.createEvidenceResolver(mKbId);
        const resolvedB = await resolver.resolve("repo://docs/b.md");
        expect(resolvedB).not.toBeNull();
        expect(resolvedB!.content).toBe(realBOnDir2);
        expect(resolvedB!.content).not.toBe(staleBOnDir1);
        expect(resolvedB!.evidence.version).toBe(
          `repo-file-v1:sha256:${hashRealB}`,
        );
        expect(resolvedB!.evidence.version).not.toContain(hashStaleB);

        const resolvedA = await resolver.resolve("repo://docs/only-a.md");
        expect(resolvedA).not.toBeNull();
        expect(resolvedA!.content).toBe(contentA);
        expect(resolvedA!.evidence.version).toBe(
          `repo-file-v1:sha256:${hashA}`,
        );

        expect(await resolver.resolve("repo://docs/excluded.md")).toBeNull();

        const claimPage = "wiki/r10-p103-manifest-claim.md";
        await bApi.putPage(
          mKbId,
          claimPage,
          "---\ntitle: Manifest Scoped Claim\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://docs/b.md\n---\n\n## Manifest Rule\n\nReads docs/b.md strictly from checkout S2.\n",
        );
        await bApi.post(kb(mKbId, "/pages/claims"), {
          path: claimPage,
          operations: [
            {
              op: "add",
              statement: "docs/b.md resolves to authoritative checkout S2",
              evidence: [{ resource: "repo://docs/b.md" }],
            },
          ],
        });
        const storedClaims = await b.runtime.db.getPageClaims(mKbId, claimPage);
        expect(storedClaims?.claims[0]?.evidence[0]?.version).toBe(
          `repo-file-v1:sha256:${hashRealB}`,
        );
        const inspected =
          await b.runtime.kbService.claimsService.inspectPageClaims(
            mKbId,
            claimPage,
          );
        expect(inspected.issues).toEqual([]);
      },
    );

    test(
      "auto-provisioning R10 P2-01: fallback compileScenario and reviewMonitored deduplicate repo baselines without commitSha and upgrade stale per-file shaV1 to shaV2",
      { timeout: 45_000 },
      async () => {
        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
        const shaV1 = "3333333333333333333333333333333333333333";
        const shaV2 = "4444444444444444444444444444444444444444";
        let sha = shaV1;
        let compareCalled = false;
        const files: Record<string, { blobSha: string; markdown: string }> = {
          "docs/b.md": {
            blobSha: "blob-r10-b-v1",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing version one.\n",
          },
          "docs/a.md": {
            blobSha: "blob-r10-a-v1",
            markdown:
              "# Settlement Ledger\n\n## Posting Rules\n\nSettlement ledger posting rules stay unchanged at v1.\n",
          },
        };
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/r10-two-file-compile-dedup") {
              return Response.json({
                id: 1021,
                name: "r10-two-file-compile-dedup",
                full_name: "acme/r10-two-file-compile-dedup",
                default_branch: "main",
                html_url: "https://github.com/acme/r10-two-file-compile-dedup",
              });
            }
            if (p === "/repos/acme/r10-two-file-compile-dedup/commits/main") {
              return Response.json({ sha });
            }
            if (
              p ===
              `/repos/acme/r10-two-file-compile-dedup/compare/${shaV1}...${shaV2}`
            ) {
              compareCalled = true;
              return Response.json({
                files: [
                  {
                    filename: "docs/b.md",
                    status: "modified",
                    sha: files["docs/b.md"]!.blobSha,
                  },
                ],
              });
            }
            if (
              p === `/repos/acme/r10-two-file-compile-dedup/git/trees/${sha}`
            ) {
              return Response.json({
                sha,
                truncated: false,
                tree: ["docs/b.md", "docs/a.md"].map((filePath) => ({
                  path: filePath,
                  type: "blob",
                  sha: files[filePath]!.blobSha,
                  size: Buffer.byteLength(files[filePath]!.markdown, "utf8"),
                })),
              });
            }
            const prefix = "/repos/acme/r10-two-file-compile-dedup/contents/";
            if (p.startsWith(prefix)) {
              const filePath = p.slice(prefix.length);
              const entry = files[filePath];
              if (entry) {
                return Response.json({
                  path: filePath,
                  sha: entry.blobSha,
                  encoding: "base64",
                  content: Buffer.from(entry.markdown, "utf8").toString(
                    "base64",
                  ),
                });
              }
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        try {
          const b = await harness.boot("okfkb-e2e-r10-p201-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${up.port}`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitBootOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 25_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };
          const provisionPayload = {
            type: "github",
            name: "R10 Two-File Compile Dedup Repo",
            syncMode: "incremental",
            autoCompile: true,
            autoGenerateScenarios: true,
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "r10-two-file-compile-dedup",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_r10_compile_dedup_token",
            },
          };

          const provV1 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          const fKbId = String(asRecord(provV1.kb).id);
          const opV1 = await waitBootOp(String(asRecord(provV1.operation).id));
          expect(opV1.status).toBe("completed");
          expect(asRecord(asRecord(opV1.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV1 = await b.runtime.db.listDataSources(fKbId);
          expect(sourcesV1).toHaveLength(2);
          const aV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/a.md"))!;
          const bV1 = sourcesV1.find((s) => s.uri?.endsWith("/docs/b.md"))!;
          expect(sourcesV1[0]!.id).toBe(aV1.id);

          const scenariosV1 = recs(
            (await bApi.get(kb(fKbId, "/scenarios"))).items,
          );
          expect(scenariosV1.length).toBeGreaterThanOrEqual(1);
          const baseScenV1 = scenariosV1[0]!;
          const domainPath = String(baseScenV1.domainPath);
          const repoUri = String(recs(baseScenV1.repoBaselines)[0]!.repository);
          const stepPages = recs(baseScenV1.steps).map((st) => String(st.page));

          await bApi.post(
            kb(fKbId, "/pages/verify"),
            { page: domainPath, publish: true },
            200,
          );
          const draftStepPages = [
            ...new Set(
              recs(baseScenV1.steps)
                .filter((step) => step.state === "draft")
                .map((step) => String(step.page)),
            ),
          ];
          await draftStepPages.reduce<Promise<void>>(
            (chain, stepPage) =>
              chain.then(async () => {
                await bApi.post(
                  kb(fKbId, "/pages/verify"),
                  { page: stepPage, publish: true },
                  200,
                );
              }),
            Promise.resolve(),
          );

          const monitoredPath = String(
            asRecord(
              (
                await bApi.post(kb(fKbId, "/scenarios"), {
                  title: "R10 Monitored Ledger Routing Flow",
                  owner: "platform",
                  domain: domainPath,
                  body: "## Flow\n\nCovers Settlement Ledger Posting Rules and Payout Routing.\n",
                  questions: [],
                  research: {
                    query: "Settlement Ledger Posting Rules Payout Routing",
                    symbols: [],
                    autoUpdate: true,
                  },
                  steps: stepPages.map((stepPage) => ({
                    page: stepPage,
                    action: "Verify settlement ledger and payout routing step",
                  })),
                  repoBaselines: [
                    {
                      repository: repoUri,
                      sourceId: aV1.id,
                      branch: "main",
                      commitSha: shaV1,
                    },
                  ],
                })
              ).page,
            ).path,
          );
          await bApi.post(
            kb(fKbId, "/pages/verify"),
            { page: monitoredPath, publish: true },
            200,
          );

          await Bun.sleep(30);
          sha = shaV2;
          files["docs/b.md"] = {
            blobSha: "blob-r10-b-v2",
            markdown:
              "# Payout Routing\n\n## Channel Selection\n\nPayout channel routing updated at version two with priority fallback.\n",
          };

          const provV2 = await bApi.post(
            `${WS}/sync/provision`,
            provisionPayload,
            202,
          );
          expect(compareCalled).toBe(true);
          const opV2 = await waitBootOp(String(asRecord(provV2.operation).id));
          expect(opV2.status).toBe("completed");
          expect(asRecord(asRecord(opV2.stages).scenarios).status).toBe(
            "completed",
          );

          const sourcesV2 = await b.runtime.db.listDataSources(fKbId);
          const aV2 = sourcesV2.find((s) => s.id === aV1.id)!;
          const bV2 = sourcesV2.find((s) => s.id === bV1.id)!;
          expect(sourcesV2[0]!.id).toBe(aV2.id);
          expect(aV2.metadata.commitSha).toBe(shaV1);
          expect(bV2.metadata.commitSha).toBe(shaV2);

          const compiledA = await bApi.post(
            kb(fKbId, "/scenarios/compile"),
            {
              query: "Settlement Ledger Posting Rules",
              domain: domainPath,
              mode: "fallback",
            },
            200,
          );
          expect(compiledA.synthesisMode).toBe("deterministic-fallback");
          const baselinesA = recs(compiledA.repoBaselines);
          expect(baselinesA).toHaveLength(1);
          expect(baselinesA[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });
          const draftBaselinesA = recs(asRecord(compiledA.draft).repoBaselines);
          expect(draftBaselinesA).toHaveLength(1);
          expect(draftBaselinesA[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });

          const compiledBoth = await bApi.post(
            kb(fKbId, "/scenarios/compile"),
            {
              scenario: monitoredPath,
              query: "Settlement Ledger Posting Rules Payout Routing",
              mode: "fallback",
            },
            200,
          );
          expect(compiledBoth.synthesisMode).toBe("deterministic-fallback");
          const baselinesBoth = recs(compiledBoth.repoBaselines);
          expect(baselinesBoth).toHaveLength(1);
          expect(baselinesBoth[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });
          const draftBaselinesBoth = recs(
            asRecord(compiledBoth.draft).repoBaselines,
          );
          expect(draftBaselinesBoth).toHaveLength(1);
          expect(draftBaselinesBoth[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });

          let openForMonitored = recs(
            (await bApi.get(kb(fKbId, "/proposals?status=open"))).items,
          ).filter((prop) => prop.path === monitoredPath);
          if (openForMonitored.length === 0) {
            const kbObj = (await b.runtime.db.getKnowledgeBase(fKbId))!;
            await b.runtime.kbService.reviewMonitoredScenarios(kbObj);
            openForMonitored = recs(
              (await bApi.get(kb(fKbId, "/proposals?status=open"))).items,
            ).filter((prop) => prop.path === monitoredPath);
          }
          expect(openForMonitored).toHaveLength(1);
          const propId = String(openForMonitored[0]!.id);
          const propDetail = asRecord(
            (await bApi.get(kb(fKbId, `/proposals/${propId}`))).proposal,
          );
          const proposedMd = String(propDetail.proposedMarkdown);
          const proposedScenario = readScenario(
            parseFrontmatterFields(proposedMd) ?? {},
          );
          expect(proposedScenario?.repoBaselines).toHaveLength(1);
          expect(proposedScenario?.repoBaselines?.[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });

          await bApi.post(
            kb(fKbId, `/proposals/${propId}/approve`),
            { force: true },
            200,
          );
          const updatedMonitored = asRecord(
            (await bApi.getPage(fKbId, monitoredPath)).page,
          );
          const monitoredBaselines = recs(
            asRecord(updatedMonitored.scenario).repoBaselines,
          );
          expect(monitoredBaselines).toHaveLength(1);
          expect(monitoredBaselines[0]).toMatchObject({
            repository: repoUri,
            branch: "main",
            sourceId: bV2.id,
            commitSha: shaV2,
          });
        } finally {
          up.stop(true);
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
        }
      },
    );

    test(
      "auto-provisioning R11/R12/R13/R14/R15: branch-pinned baselines, explicit git refs, and ClaimsService repoRoot enforce branch, manifest, and source-type isolation",
      { timeout: 60_000 },
      async () => {
        const b = await harness.boot("okfkb-e2e-r11-", {
          NODE_ENV: "test",
          AUTH_REQUIRED: "false",
          SERVER_ROLE: "all",
          DEV_API_KEY: DEV_KEY,
          WORKER_POLL_MS: "100",
        });
        const bApi = createClient(b.baseUrl, { token: DEV_KEY });
        const sm = b.runtime.kbService.storageManager;
        const repoUri = "github://acme/branch-repo";
        const uriR1 = `${repoUri}@release/v1/docs/rules.md`;
        const uriR2 = `${repoUri}@release/v2/docs/rules.md`;
        const mdR2 =
          "# Release V2 Rules\n\n## Settlement Limit\n\nRelease v2 raises the daily clearing limit to 5000 USD.\n";
        const hashR2 = new Bun.CryptoHasher("sha256")
          .update(mdR2)
          .digest("hex");

        const p101KbId = await bApi.createKb({
          name: "R11 P1-01 Branch Preservation KB",
          mode: "hybrid",
          language: "en",
        });
        const srcP101V2Id = "src_r11_p101_release_v2";
        const keyP101V2 = await sm.saveSourceDocument(
          p101KbId,
          {
            sourceId: srcP101V2Id,
            markdown: mdR2,
            pages: [{ page_number: 1, text: mdR2 }],
            contentHash: hashR2,
            uri: uriR2,
          },
          "r11_p101_v2",
        );
        await b.runtime.db.upsertDataSource({
          id: srcP101V2Id,
          kbId: p101KbId,
          type: "git",
          name: "rules.md",
          uri: uriR2,
          status: "ready",
          config: { branch: "release/v2" },
          contentHash: hashR2,
          metadata: {
            externalUri: uriR2,
            branch: "release/v2",
            path: "docs/rules.md",
            commitSha: "sha_r2",
            sourceDocObjectKey: keyP101V2,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const domainPath = String(
          asRecord(
            (
              await bApi.post(kb(p101KbId, "/domains"), {
                title: "Release V1 Clearing Domain",
                owner: "platform",
                body: "Tracks release/v1 clearing baseline preservation.",
              })
            ).page,
          ).path,
        );
        await bApi.post(
          kb(p101KbId, "/pages/verify"),
          { page: domainPath, publish: true },
          200,
        );

        const stepPath = "wiki/release-v1-clearing-step.md";
        await bApi.putPage(
          p101KbId,
          stepPath,
          "---\ntitle: Release V1 Clearing Limit\ntype: concept\nstatus: stable\n---\n\n# Release V1 Clearing Limit\n\nRelease v1 enforces a 1000 USD daily clearing limit.\n",
        );
        const scenPath = String(
          asRecord(
            (
              await bApi.post(kb(p101KbId, "/scenarios"), {
                title: "R11 Pinned Release V1 Baseline Scenario",
                owner: "platform",
                domain: domainPath,
                body: "## Flow\n\nPreserves release/v1 baseline when only release/v2 exists.\n",
                questions: [],
                research: {
                  query: "Release V1 Clearing Limit",
                  symbols: [],
                  autoUpdate: false,
                },
                steps: [
                  {
                    page: stepPath,
                    action: "Verify release/v1 clearing limit",
                  },
                ],
                repoBaselines: [
                  {
                    repository: repoUri,
                    branch: "release/v1",
                    commitSha: "sha_r1",
                  },
                ],
              })
            ).page,
          ).path,
        );

        const compiled = await bApi.post(
          kb(p101KbId, "/scenarios/compile"),
          { scenario: scenPath, mode: "fallback" },
          200,
        );
        expect(
          recs(compiled.repoBaselines).find(
            (base) =>
              base.repository === repoUri && base.branch === "release/v1",
          ),
        ).toEqual({
          repository: repoUri,
          branch: "release/v1",
          commitSha: "sha_r1",
        });
        expect(
          recs(asRecord(compiled.draft).repoBaselines).find(
            (base) =>
              base.repository === repoUri && base.branch === "release/v1",
          ),
        ).toEqual({
          repository: repoUri,
          branch: "release/v1",
          commitSha: "sha_r1",
        });

        const auditRes = await bApi.post(
          kb(p101KbId, "/scenarios/audit"),
          {
            scenarioPaths: [scenPath],
            mode: "full_self_audit",
            autoPropose: false,
            escalateGaps: false,
          },
          200,
        );
        expect(Number(asRecord(auditRes.summary).scannedScenarios)).toBe(1);
        expect(
          recs(auditRes.findings).filter(
            (f) => f.kind === "repo_baseline_behind",
          ),
        ).toEqual([]);

        await bApi.post(
          kb(p101KbId, "/pages/verify"),
          { page: scenPath, publish: true },
          200,
        );
        const verifiedPage = asRecord(
          (await bApi.getPage(p101KbId, scenPath)).page,
        );
        expect(verifiedPage.status).toBe("stable");
        expect(recs(asRecord(verifiedPage.scenario).repoBaselines)).toEqual([
          {
            repository: repoUri,
            branch: "release/v1",
            commitSha: "sha_r1",
          },
        ]);

        const localRepoUri = "https://github.com/acme/r12-local-branch-repo";
        const localMdR1 =
          "# Local Release V1 Rules\n\nLocal release/v1 clearing limit is 1000 USD.\n";
        const localMdR2 =
          "# Local Release V2 Rules\n\nLocal release/v2 clearing limit is 5000 USD.\n";
        const localHashR1 = new Bun.CryptoHasher("sha256")
          .update(localMdR1)
          .digest("hex");
        const localRepoDir = harness.initGitRepo(
          "okfkb-r12-p101-local-git-",
          { "docs/rules.md": localMdR1 },
          "Seed local release/v1",
        );
        const runLocalGit = (args: string[]) => {
          const res = Bun.spawnSync(["git", ...args], {
            cwd: localRepoDir,
            stdout: "pipe",
            stderr: "pipe",
          });
          expect(res.exitCode).toBe(0);
          return res.stdout.toString().trim();
        };
        runLocalGit(["checkout", "-B", "release/v1"]);
        const localShaR1 = runLocalGit(["rev-parse", "HEAD"]);
        runLocalGit(["checkout", "-b", "release/v2"]);
        await Bun.write(path.join(localRepoDir, "docs/rules.md"), localMdR2);
        runLocalGit(["add", "docs/rules.md"]);
        runLocalGit(["commit", "-m", "Switch local checkout to release/v2"]);
        const localShaR2 = runLocalGit(["rev-parse", "HEAD"]);
        expect(localShaR2).not.toBe(localShaR1);
        expect(runLocalGit(["rev-parse", "--abbrev-ref", "HEAD"])).toBe(
          "release/v2",
        );

        const srcR12LocalId = "src_r12_p101_local_switched";
        await b.runtime.db.upsertDataSource({
          id: srcR12LocalId,
          kbId: p101KbId,
          type: "git",
          name: "branch-repo-local",
          uri: localRepoUri,
          status: "ready",
          config: { repoUrl: localRepoUri, branch: "release/v1" },
          contentHash: localHashR1,
          metadata: {
            repoRoot: localRepoDir,
            branch: "release/v1",
            commitSha: localShaR1,
            files: ["docs/rules.md"],
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const scenWithSourceIdPath = String(
          asRecord(
            (
              await bApi.post(kb(p101KbId, "/scenarios"), {
                title: "R12 Pinned SourceId Release V1 Baseline Scenario",
                owner: "platform",
                domain: domainPath,
                body: "## Flow\n\nPreserves release/v1 baselines even when pinned sourceId now reports release/v2.\n",
                questions: [],
                research: {
                  query: "Release V1 Clearing Limit",
                  symbols: [],
                  autoUpdate: false,
                },
                steps: [
                  {
                    page: stepPath,
                    action: "Verify release/v1 clearing limit with sourceId",
                  },
                ],
                repoBaselines: [
                  {
                    sourceId: srcP101V2Id,
                    repository: repoUri,
                    branch: "release/v1",
                    commitSha: "sha_r1",
                  },
                  {
                    sourceId: srcR12LocalId,
                    repository: localRepoUri,
                    branch: "release/v1",
                    commitSha: localShaR1,
                  },
                ],
              })
            ).page,
          ).path,
        );

        const compiledWithSourceId = await bApi.post(
          kb(p101KbId, "/scenarios/compile"),
          { scenario: scenWithSourceIdPath, mode: "fallback" },
          200,
        );
        for (const list of [
          recs(compiledWithSourceId.repoBaselines),
          recs(asRecord(compiledWithSourceId.draft).repoBaselines),
        ]) {
          expect(
            list.find(
              (base) =>
                base.repository === repoUri && base.branch === "release/v1",
            ),
          ).toEqual({
            sourceId: srcP101V2Id,
            repository: repoUri,
            branch: "release/v1",
            commitSha: "sha_r1",
          });
          expect(
            list.find(
              (base) =>
                base.repository === localRepoUri &&
                base.branch === "release/v1",
            ),
          ).toEqual({
            sourceId: srcR12LocalId,
            repository: localRepoUri,
            branch: "release/v1",
            commitSha: localShaR1,
          });
        }

        const auditWithSourceId = await bApi.post(
          kb(p101KbId, "/scenarios/audit"),
          {
            scenarioPaths: [scenWithSourceIdPath],
            mode: "full_self_audit",
            autoPropose: false,
            escalateGaps: false,
          },
          200,
        );
        expect(
          Number(asRecord(auditWithSourceId.summary).scannedScenarios),
        ).toBe(1);
        expect(
          recs(auditWithSourceId.findings).filter(
            (f) => f.kind === "repo_baseline_behind",
          ),
        ).toEqual([]);

        await bApi.post(
          kb(p101KbId, "/pages/verify"),
          { page: scenWithSourceIdPath, publish: true },
          200,
        );
        const verifiedWithSourceId = asRecord(
          (await bApi.getPage(p101KbId, scenWithSourceIdPath)).page,
        );
        expect(verifiedWithSourceId.status).toBe("stable");
        expect(
          recs(asRecord(verifiedWithSourceId.scenario).repoBaselines),
        ).toEqual([
          {
            sourceId: srcP101V2Id,
            repository: repoUri,
            branch: "release/v1",
            commitSha: "sha_r1",
          },
          {
            sourceId: srcR12LocalId,
            repository: localRepoUri,
            branch: "release/v1",
            commitSha: localShaR1,
          },
        ]);

        const verifyExplicitRefBranchIsolation = async (
          label: string,
          multiSource: boolean,
        ) => {
          const refKbId = await bApi.createKb({
            name: `R11 P1-02 ${label} KB`,
            mode: "hybrid",
            language: "en",
          });
          const primaryId = `src_r11_p102_${label}_v2_a`;
          const primaryKey = await sm.saveSourceDocument(
            refKbId,
            {
              sourceId: primaryId,
              markdown: mdR2,
              pages: [{ page_number: 1, text: mdR2 }],
              contentHash: hashR2,
              uri: repoUri,
            },
            `r11_p102_${label}_a`,
          );
          await b.runtime.db.upsertDataSource({
            id: primaryId,
            kbId: refKbId,
            type: "git",
            name: "branch-repo-v2-primary",
            uri: repoUri,
            status: "ready",
            config: { repoUrl: repoUri, branch: "release/v2" },
            contentHash: hashR2,
            metadata: {
              branch: "release/v2",
              commitSha: "sha_r2",
              files: ["docs/rules.md"],
              sourceDocObjectKey: primaryKey,
            },
            lastSyncedAt: "2026-01-02T00:00:00.000Z",
            createdAt: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
          });

          if (multiSource) {
            const mdOther =
              "# Release V2 Other\n\n## Auxiliary Guide\n\nAuxiliary rules on release/v2.\n";
            const hashOther = new Bun.CryptoHasher("sha256")
              .update(mdOther)
              .digest("hex");
            const secondaryId = `src_r11_p102_${label}_v2_b`;
            const secondaryKey = await sm.saveSourceDocument(
              refKbId,
              {
                sourceId: secondaryId,
                markdown: mdOther,
                pages: [{ page_number: 1, text: mdOther }],
                contentHash: hashOther,
                uri: repoUri,
              },
              `r11_p102_${label}_b`,
            );
            await b.runtime.db.upsertDataSource({
              id: secondaryId,
              kbId: refKbId,
              type: "git",
              name: "branch-repo-v2-secondary",
              uri: repoUri,
              status: "ready",
              config: { repoUrl: repoUri, branch: "release/v2" },
              contentHash: hashOther,
              metadata: {
                branch: "release/v2",
                commitSha: "sha_r2_extra",
                files: ["docs/other.md"],
                sourceDocObjectKey: secondaryKey,
              },
              lastSyncedAt: "2026-01-03T00:00:00.000Z",
              createdAt: "2026-01-03T00:00:00.000Z",
              updatedAt: "2026-01-03T00:00:00.000Z",
            });
          }

          await bApi.putPage(
            refKbId,
            "wiki/release-v1/rules.md",
            `---\ntitle: Release V1 Explicit Ref Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriR1}\n---\n\n# Release V1 Explicit Ref Rules\n\nReferences release/v1 explicitly while KB only holds release/v2.\n`,
          );

          const refKb = (await b.runtime.db.getKnowledgeBase(refKbId))!;
          const actor = workspaceSystemPrincipal(
            refKb.workspaceId,
            `okf-kb/r11-p102-${label}`,
          );
          const gen = await autoGenerateScenariosForKb(
            b.runtime.kbService,
            actor,
            refKb,
            `rev_r11_p102_${label}`,
          );
          expect(gen.failedWriteCount).toBe(0);
          expect(gen.generatedScenarioCount).toBe(1);

          const scenarios = recs(
            (await bApi.get(kb(refKbId, "/scenarios"))).items,
          );
          expect(scenarios).toHaveLength(1);
          const scen = scenarios[0]!;
          expect(scen.repoBaselines ?? []).toEqual([]);
          expect(scen.claimBindings ?? []).toEqual([]);
          const questions = asArray(scen.questions).map(String);
          expect(questions).toContain(
            `Unresolved explicit source reference: ${uriR1}`,
          );
          expect(questions).toContain(
            "No direct source evidence matched for this scenario; please review manually and add source citations.",
          );
        };

        await verifyExplicitRefBranchIsolation("single", false);
        await verifyExplicitRefBranchIsolation("multi", true);

        const r12PrefixKbId = await bApi.createKb({
          name: "R12 P1-02 Shorter Branch Prefix KB",
          mode: "hybrid",
          language: "en",
        });
        const mdRelease =
          "# Release Base Rules\n\n## Settlement Limit\n\nRelease base enforces a 2000 USD daily clearing limit.\n";
        const hashRelease = new Bun.CryptoHasher("sha256")
          .update(mdRelease)
          .digest("hex");
        const srcReleaseId = "src_r12_p102_release";
        const releaseKey = await sm.saveSourceDocument(
          r12PrefixKbId,
          {
            sourceId: srcReleaseId,
            markdown: mdRelease,
            pages: [{ page_number: 1, text: mdRelease }],
            contentHash: hashRelease,
            uri: repoUri,
          },
          "r12_p102_release",
        );
        await b.runtime.db.upsertDataSource({
          id: srcReleaseId,
          kbId: r12PrefixKbId,
          type: "git",
          name: "branch-repo-release",
          uri: repoUri,
          status: "ready",
          config: { repoUrl: repoUri, branch: "release" },
          contentHash: hashRelease,
          metadata: {
            branch: "release",
            commitSha: "sha_release",
            files: ["README.md", "docs/rules.md"],
            sourceDocObjectKey: releaseKey,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const uriRelease = `${repoUri}@release/docs/rules.md`;
        const uriReleaseRaw = `${repoUri}@release/raw/docs/rules.md`;
        const prefixUnresolvedPage = "wiki/release-v1/rules.md";
        const prefixResolvedPage = "wiki/release-base/rules.md";
        const prefixSourceIdMismatchPage = "wiki/release-v1-source-id/rules.md";
        const prefixRawMismatchPage = "wiki/release-raw-prefix/rules.md";
        await bApi.putPage(
          r12PrefixKbId,
          prefixUnresolvedPage,
          `---\ntitle: Release V1 Prefix Mismatch Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriR1}\n---\n\n# Release V1 Prefix Mismatch Rules\n\nReferences release/v1 explicitly while KB only holds shorter branch release.\n`,
        );
        await bApi.putPage(
          r12PrefixKbId,
          prefixResolvedPage,
          `---\ntitle: Release Base Exact Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriRelease}\n---\n\n# Release Base Exact Rules\n\nReferences release branch docs/rules.md explicitly.\n`,
        );
        await bApi.putPage(
          r12PrefixKbId,
          prefixSourceIdMismatchPage,
          `---\ntitle: Release V1 SourceId Mismatch Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriR1}\n    sourceId: ${srcReleaseId}\n---\n\n# Release V1 SourceId Mismatch Rules\n\nReferences release/v1 explicitly alongside release sourceId.\n`,
        );
        await bApi.putPage(
          r12PrefixKbId,
          prefixRawMismatchPage,
          `---\ntitle: Release Raw Prefix Mismatch Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriReleaseRaw}\n---\n\n# Release Raw Prefix Mismatch Rules\n\nReferences release/raw/docs/rules.md while manifest only holds README.md and docs/rules.md.\n`,
        );

        const r12PrefixKb =
          (await b.runtime.db.getKnowledgeBase(r12PrefixKbId))!;
        const r12PrefixActor = workspaceSystemPrincipal(
          r12PrefixKb.workspaceId,
          "okf-kb/r12-p102-prefix",
        );
        const r12PrefixGen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          r12PrefixActor,
          r12PrefixKb,
          "rev_r12_p102_prefix",
        );
        expect(r12PrefixGen.failedWriteCount).toBe(0);
        expect(r12PrefixGen.generatedScenarioCount).toBe(4);

        const r12PrefixScenarios = recs(
          (await bApi.get(kb(r12PrefixKbId, "/scenarios"))).items,
        );
        expect(r12PrefixScenarios).toHaveLength(4);
        const scenUnresolved = r12PrefixScenarios.find((item) =>
          recs(item.steps).some((st) => st.page === prefixUnresolvedPage),
        );
        const scenResolved = r12PrefixScenarios.find((item) =>
          recs(item.steps).some((st) => st.page === prefixResolvedPage),
        );
        const scenSourceIdMismatch = r12PrefixScenarios.find((item) =>
          recs(item.steps).some((st) => st.page === prefixSourceIdMismatchPage),
        );
        const scenRawMismatch = r12PrefixScenarios.find((item) =>
          recs(item.steps).some((st) => st.page === prefixRawMismatchPage),
        );
        expect(scenUnresolved).toBeDefined();
        expect(scenResolved).toBeDefined();
        expect(scenSourceIdMismatch).toBeDefined();
        expect(scenRawMismatch).toBeDefined();

        expect(scenUnresolved!.repoBaselines ?? []).toEqual([]);
        expect(scenUnresolved!.claimBindings ?? []).toEqual([]);
        const unresolvedQuestions = asArray(scenUnresolved!.questions).map(
          String,
        );
        expect(unresolvedQuestions).toContain(
          `Unresolved explicit source reference: ${uriR1}`,
        );
        expect(unresolvedQuestions).toContain(
          "No direct source evidence matched for this scenario; please review manually and add source citations.",
        );

        expect(scenSourceIdMismatch!.repoBaselines ?? []).toEqual([]);
        expect(scenSourceIdMismatch!.claimBindings ?? []).toEqual([]);
        const sourceIdMismatchQuestions = asArray(
          scenSourceIdMismatch!.questions,
        ).map(String);
        expect(sourceIdMismatchQuestions).toContain(
          `Unresolved explicit source reference: ${uriR1}`,
        );
        expect(sourceIdMismatchQuestions).toContain(
          "No direct source evidence matched for this scenario; please review manually and add source citations.",
        );

        expect(scenRawMismatch!.repoBaselines ?? []).toEqual([]);
        expect(scenRawMismatch!.claimBindings ?? []).toEqual([]);
        const rawMismatchQuestions = asArray(scenRawMismatch!.questions).map(
          String,
        );
        expect(rawMismatchQuestions).toContain(
          `Unresolved explicit source reference: ${uriReleaseRaw}`,
        );
        expect(rawMismatchQuestions).toContain(
          "No direct source evidence matched for this scenario; please review manually and add source citations.",
        );

        expect(recs(scenResolved!.repoBaselines)).toEqual([
          {
            repository: repoUri,
            sourceId: srcReleaseId,
            branch: "release",
            commitSha: "sha_release",
          },
        ]);
        const resolvedClaimBindings = recs(scenResolved!.claimBindings);
        expect(resolvedClaimBindings).toEqual([
          expect.objectContaining({
            resource: `${repoUri}@sha_release/docs/rules.md`,
            version: hashRelease,
            revision: "sha_release",
          }),
        ]);
        expect(
          resolvedClaimBindings.some((cb) =>
            String(cb.resource).includes("README.md"),
          ),
        ).toBe(false);
        const resolvedQuestions = asArray(scenResolved!.questions).map(String);
        expect(
          resolvedQuestions.some((q) =>
            q.includes("Unresolved explicit source reference"),
          ),
        ).toBe(false);
        expect(resolvedQuestions).not.toContain(
          "No direct source evidence matched for this scenario; please review manually and add source citations.",
        );

        const p201Dir = harness.tmpDir("okfkb-r11-p201-");
        const nonGitDir = path.join(p201Dir, "non-git-root");
        const gitDir = path.join(p201Dir, "git-root");
        const nonGitSecret =
          "# Non-Git Disk File\n\nMust never resolve via repo:// from upload or url sources.\n";
        const allowedGitContent =
          "# Allowed Git File\n\nManifested file in a real git source.\n";
        const nonGitHash = new Bun.CryptoHasher("sha256")
          .update(nonGitSecret)
          .digest("hex");
        const gitHash = new Bun.CryptoHasher("sha256")
          .update(allowedGitContent)
          .digest("hex");
        await Bun.write(
          path.join(nonGitDir, "docs/non-git-secret.md"),
          nonGitSecret,
        );
        await Bun.write(
          path.join(gitDir, "docs/allowed-git.md"),
          allowedGitContent,
        );

        const p201MixedKbId = await bApi.createKb({
          name: "R11 P2-01 Non-Git RepoRoot Ignored KB",
          mode: "hybrid",
          language: "en",
        });
        await b.runtime.db.upsertDataSource({
          id: "src_r11_p201_git",
          kbId: p201MixedKbId,
          type: "git",
          name: "r11-p201-git",
          uri: "https://github.com/acme/r11-p201-git",
          status: "ready",
          config: {
            repoUrl: "https://github.com/acme/r11-p201-git",
            branch: "main",
          },
          contentHash: gitHash,
          metadata: {
            repoRoot: gitDir,
            files: ["docs/allowed-git.md"],
            commitSha: "cccccccccccccccccccccccccccccccccccccccc",
          },
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: "src_r11_p201_upload",
          kbId: p201MixedKbId,
          type: "upload",
          name: "r11-p201-upload.md",
          status: "ready",
          config: {},
          contentHash: nonGitHash,
          metadata: { repoRoot: nonGitDir },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: "src_r11_p201_url",
          kbId: p201MixedKbId,
          type: "url",
          name: "r11-p201-url",
          uri: "https://example.invalid/r11-p201",
          status: "ready",
          config: { url: "https://example.invalid/r11-p201" },
          contentHash: nonGitHash,
          metadata: { repoRoot: nonGitDir },
          lastSyncedAt: "2026-01-03T00:00:00.000Z",
          createdAt: "2026-01-03T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        });

        const mixedResolver =
          await b.runtime.kbService.claimsService.createEvidenceResolver(
            p201MixedKbId,
          );
        expect(
          await mixedResolver.resolve("repo://docs/non-git-secret.md"),
        ).toBeNull();
        expect(
          (await mixedResolver.resolve("repo://docs/allowed-git.md"))?.content,
        ).toBe(allowedGitContent);

        const p201OnlyNonGitKbId = await bApi.createKb({
          name: "R11 P2-01 Non-Git Only KB",
          mode: "hybrid",
          language: "en",
        });
        await b.runtime.db.upsertDataSource({
          id: "src_r11_p201_only_upload",
          kbId: p201OnlyNonGitKbId,
          type: "upload",
          name: "only-upload.md",
          status: "ready",
          config: {},
          contentHash: nonGitHash,
          metadata: { repoRoot: nonGitDir },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: "src_r11_p201_only_url",
          kbId: p201OnlyNonGitKbId,
          type: "url",
          name: "only-url",
          uri: "https://example.invalid/r11-p201-only",
          status: "ready",
          config: { url: "https://example.invalid/r11-p201-only" },
          contentHash: nonGitHash,
          metadata: { repoRoot: nonGitDir },
          lastSyncedAt: "2026-01-03T00:00:00.000Z",
          createdAt: "2026-01-03T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        });

        const nonGitOnlyResolver =
          await b.runtime.kbService.claimsService.createEvidenceResolver(
            p201OnlyNonGitKbId,
          );
        const nonGitOnlyErr = await nonGitOnlyResolver
          .resolve("repo://docs/non-git-secret.md")
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(nonGitOnlyErr instanceof Error).toBe(true);
        expect(String(nonGitOnlyErr)).toContain(
          "No evidence resolver configured",
        );

        const r14IsoKbId = await bApi.createKb({
          name: "R14 P1-01 P2-01 P2-02 Isolation KB",
          mode: "hybrid",
          language: "en",
        });
        const r14UploadId = "src_r14_non_git_upload";
        const r14EmptyGitId = "src_r14_empty_manifest_git";
        const r14ManifestGitId = "src_r14_manifest_git";
        const r14EmptyRepoUri = "github://acme/r14-empty-repo";
        const r14ManifestRepoUri = "github://acme/r14-manifest-repo";
        const r14ScopedMd =
          "# Scoped Package Rules\n\nRules stored under packages/@team/rules.md.\n";
        const r14ScopedHash = new Bun.CryptoHasher("sha256")
          .update(r14ScopedMd)
          .digest("hex");
        const r14UploadKey = await sm.saveSourceDocument(
          r14IsoKbId,
          {
            sourceId: r14UploadId,
            markdown: nonGitSecret,
            pages: [{ page_number: 1, text: nonGitSecret }],
            contentHash: nonGitHash,
            uri: `doc://${r14UploadId}`,
          },
          "r14_non_git_upload",
        );
        const r14EmptyKey = await sm.saveSourceDocument(
          r14IsoKbId,
          {
            sourceId: r14EmptyGitId,
            markdown: mdRelease,
            pages: [{ page_number: 1, text: mdRelease }],
            contentHash: hashRelease,
            uri: r14EmptyRepoUri,
          },
          "r14_empty_manifest_git",
        );
        const r14ManifestKey = await sm.saveSourceDocument(
          r14IsoKbId,
          {
            sourceId: r14ManifestGitId,
            markdown: r14ScopedMd,
            pages: [{ page_number: 1, text: r14ScopedMd }],
            contentHash: r14ScopedHash,
            uri: r14ManifestRepoUri,
          },
          "r14_manifest_git",
        );
        await b.runtime.db.upsertDataSource({
          id: r14UploadId,
          kbId: r14IsoKbId,
          type: "upload",
          name: "r14-upload-only.md",
          status: "ready",
          config: {},
          contentHash: nonGitHash,
          metadata: { sourceDocObjectKey: r14UploadKey },
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: r14EmptyGitId,
          kbId: r14IsoKbId,
          type: "git",
          name: "r14-empty-repo",
          uri: r14EmptyRepoUri,
          status: "ready",
          config: { repoUrl: r14EmptyRepoUri, branch: "release" },
          contentHash: hashRelease,
          metadata: {
            branch: "release",
            commitSha: "sha_r14_empty",
            files: [],
            sourceDocObjectKey: r14EmptyKey,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: r14ManifestGitId,
          kbId: r14IsoKbId,
          type: "git",
          name: "r14-manifest-repo",
          uri: r14ManifestRepoUri,
          status: "ready",
          config: { repoUrl: r14ManifestRepoUri, branch: "main" },
          contentHash: r14ScopedHash,
          metadata: {
            branch: "main",
            commitSha: "sha_r14_manifest",
            files: ["README.md", "docs/rules.md", "packages/@team/rules.md"],
            sourceDocObjectKey: r14ManifestKey,
          },
          lastSyncedAt: "2026-01-03T00:00:00.000Z",
          createdAt: "2026-01-03T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        });

        const r14NonGitPage = "wiki/r14-p101-non-git/rules.md";
        const r14EmptyFilesPage = "wiki/r14-p101-empty-files/rules.md";
        const r14RawRelPage = "wiki/r14-p201-raw-rel/rules.md";
        const r14ScopedAtPage = "wiki/r14-p202-scoped-at/rules.md";
        const r14EmptyExplicitUri = `${r14EmptyRepoUri}@release/docs/rules.md`;
        await bApi.putPage(
          r14IsoKbId,
          r14NonGitPage,
          `---\ntitle: R14 P1-01 Non-Git Repo Ref\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://docs/rules.md\n    sourceId: ${r14UploadId}\n---\n\n# R14 P1-01 Non-Git Repo Ref\n\nRejects repo:// when pinned sourceId is non-Git.\n`,
        );
        await bApi.putPage(
          r14IsoKbId,
          r14EmptyFilesPage,
          `---\ntitle: R14 P1-01 Empty Manifest Repo Ref\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://docs/rules.md\n    sourceId: ${r14EmptyGitId}\n  - resource: ${r14EmptyExplicitUri}\n    sourceId: ${r14EmptyGitId}\n---\n\n# R14 P1-01 Empty Manifest Repo Ref\n\nRejects repo:// and explicit git refs against empty files manifest.\n`,
        );
        await bApi.putPage(
          r14IsoKbId,
          r14RawRelPage,
          "---\ntitle: R14 P2-01 Relative Raw Path\ntype: concept\nstatus: draft\nsources:\n  - resource: raw/docs/rules.md\n---\n\n# R14 P2-01 Relative Raw Path\n\nMust never strip raw/ to match Git manifest entries.\n",
        );
        await bApi.putPage(
          r14IsoKbId,
          r14ScopedAtPage,
          `---\ntitle: R14 P2-02 Scoped At Repo Path\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://packages/@team/rules.md\n    sourceId: ${r14ManifestGitId}\n---\n\n# R14 P2-02 Scoped At Repo Path\n\nResolves repo:// path containing @ cleanly.\n`,
        );

        const r14IsoKb = (await b.runtime.db.getKnowledgeBase(r14IsoKbId))!;
        const r14IsoGen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          workspaceSystemPrincipal(r14IsoKb.workspaceId, "okf-kb/r14-iso"),
          r14IsoKb,
          "rev_r14_iso",
        );
        expect(r14IsoGen.failedWriteCount).toBe(0);
        expect(r14IsoGen.generatedScenarioCount).toBe(4);

        const r14IsoScens = recs(
          (await bApi.get(kb(r14IsoKbId, "/scenarios"))).items,
        );
        const scenR14NonGit = r14IsoScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14NonGitPage),
        );
        const scenR14Empty = r14IsoScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14EmptyFilesPage),
        );
        const scenR14RawRel = r14IsoScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14RawRelPage),
        );
        const scenR14ScopedAt = r14IsoScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14ScopedAtPage),
        );
        expect(scenR14NonGit).toBeDefined();
        expect(scenR14Empty).toBeDefined();
        expect(scenR14RawRel).toBeDefined();
        expect(scenR14ScopedAt).toBeDefined();

        expect(scenR14NonGit!.repoBaselines ?? []).toEqual([]);
        expect(scenR14NonGit!.claimBindings ?? []).toEqual([]);
        expect(asArray(scenR14NonGit!.questions).map(String)).toContain(
          "Unresolved explicit source reference: repo://docs/rules.md",
        );

        expect(scenR14Empty!.repoBaselines ?? []).toEqual([]);
        expect(scenR14Empty!.claimBindings ?? []).toEqual([]);
        const r14EmptyQs = asArray(scenR14Empty!.questions).map(String);
        expect(r14EmptyQs).toContain(
          "Unresolved explicit source reference: repo://docs/rules.md",
        );
        expect(r14EmptyQs).toContain(
          `Unresolved explicit source reference: ${r14EmptyExplicitUri}`,
        );

        expect(scenR14RawRel!.repoBaselines ?? []).toEqual([]);
        expect(scenR14RawRel!.claimBindings ?? []).toEqual([]);
        expect(asArray(scenR14RawRel!.questions).map(String)).toContain(
          "No direct source evidence matched for this scenario; please review manually and add source citations.",
        );

        expect(recs(scenR14ScopedAt!.repoBaselines)).toEqual([
          {
            repository: r14ManifestRepoUri,
            sourceId: r14ManifestGitId,
            branch: "main",
            commitSha: "sha_r14_manifest",
          },
        ]);
        const scopedBindings = recs(scenR14ScopedAt!.claimBindings);
        expect(scopedBindings).toEqual([
          expect.objectContaining({
            resource: `${r14ManifestRepoUri}@sha_r14_manifest/packages/@team/rules.md`,
            version: r14ScopedHash,
            revision: "sha_r14_manifest",
          }),
        ]);
        expect(
          scopedBindings.some((cb) =>
            String(cb.resource).includes("README.md"),
          ),
        ).toBe(false);
        expect(
          asArray(scenR14ScopedAt!.questions)
            .map(String)
            .some((q) => q.includes("Unresolved explicit source reference")),
        ).toBe(false);

        const r14CaseShaKbId = await bApi.createKb({
          name: "R14 P1-02 P1-03 Case And Commit SHA KB",
          mode: "hybrid",
          language: "en",
        });
        const r14OldId = "src_r14_release_old";
        const r14NewerId = "src_r14_release_newer";
        const r14NewerMd =
          "# Newer Release Other\n\nNewer commit on same release branch.\n";
        const r14NewerHash = new Bun.CryptoHasher("sha256")
          .update(r14NewerMd)
          .digest("hex");
        const r14OldKey = await sm.saveSourceDocument(
          r14CaseShaKbId,
          {
            sourceId: r14OldId,
            markdown: mdRelease,
            pages: [{ page_number: 1, text: mdRelease }],
            contentHash: hashRelease,
            uri: repoUri,
          },
          "r14_release_old",
        );
        const r14NewerKey = await sm.saveSourceDocument(
          r14CaseShaKbId,
          {
            sourceId: r14NewerId,
            markdown: r14NewerMd,
            pages: [{ page_number: 1, text: r14NewerMd }],
            contentHash: r14NewerHash,
            uri: repoUri,
          },
          "r14_release_newer",
        );
        await b.runtime.db.upsertDataSource({
          id: r14OldId,
          kbId: r14CaseShaKbId,
          type: "git",
          name: "r14-release-old",
          uri: repoUri,
          status: "ready",
          config: { repoUrl: repoUri, branch: "release" },
          contentHash: hashRelease,
          metadata: {
            branch: "release",
            commitSha: "sha_release",
            files: ["docs/Rules.md", "docs/rules.md"],
            sourceDocObjectKey: r14OldKey,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: r14NewerId,
          kbId: r14CaseShaKbId,
          type: "git",
          name: "r14-release-newer",
          uri: repoUri,
          status: "ready",
          config: { repoUrl: repoUri, branch: "release" },
          contentHash: r14NewerHash,
          metadata: {
            branch: "release",
            commitSha: "sha_newer",
            files: ["docs/other.md"],
            sourceDocObjectKey: r14NewerKey,
          },
          lastSyncedAt: "2026-01-03T00:00:00.000Z",
          createdAt: "2026-01-03T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        });

        const r14CasePage = "wiki/r14-p102-case/rules.md";
        const r14ShaPage = "wiki/r14-p103-sha/rules.md";
        const r14WrongCasePage = "wiki/r14-p102-wrong-case/rules.md";
        const uriReleaseSha = `${repoUri}@sha_release/docs/rules.md`;
        const uriReleaseWrongCase = `${repoUri}@release/docs/RULES.md`;
        await bApi.putPage(
          r14CaseShaKbId,
          r14CasePage,
          `---\ntitle: R14 P1-02 Exact Case Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriRelease}\n---\n\n# R14 P1-02 Exact Case Rules\n\nBinds docs/rules.md without conflating with docs/Rules.md.\n`,
        );
        await bApi.putPage(
          r14CaseShaKbId,
          r14ShaPage,
          `---\ntitle: R14 P1-03 Own Commit SHA Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriReleaseSha}\n---\n\n# R14 P1-03 Own Commit SHA Rules\n\nPreserves matched source sha_release in bindingUri even with sha_newer on same branch.\n`,
        );
        await bApi.putPage(
          r14CaseShaKbId,
          r14WrongCasePage,
          `---\ntitle: R14 P1-02 Wrong Case Rules\ntype: concept\nstatus: draft\nsources:\n  - resource: ${uriReleaseWrongCase}\n---\n\n# R14 P1-02 Wrong Case Rules\n\nRejects non-matching casing docs/RULES.md.\n`,
        );

        const r14CaseShaKb =
          (await b.runtime.db.getKnowledgeBase(r14CaseShaKbId))!;
        const r14CaseShaGen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          workspaceSystemPrincipal(
            r14CaseShaKb.workspaceId,
            "okf-kb/r14-case-sha",
          ),
          r14CaseShaKb,
          "rev_r14_case_sha",
        );
        expect(r14CaseShaGen.failedWriteCount).toBe(0);
        expect(r14CaseShaGen.generatedScenarioCount).toBe(3);

        const r14CaseShaScens = recs(
          (await bApi.get(kb(r14CaseShaKbId, "/scenarios"))).items,
        );
        const scenR14Case = r14CaseShaScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14CasePage),
        );
        const scenR14Sha = r14CaseShaScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14ShaPage),
        );
        const scenR14WrongCase = r14CaseShaScens.find((item) =>
          recs(item.steps).some((st) => st.page === r14WrongCasePage),
        );
        expect(scenR14Case).toBeDefined();
        expect(scenR14Sha).toBeDefined();
        expect(scenR14WrongCase).toBeDefined();

        const caseBindings = recs(scenR14Case!.claimBindings);
        expect(caseBindings).toEqual([
          expect.objectContaining({
            resource: `${repoUri}@sha_release/docs/rules.md`,
            version: hashRelease,
            revision: "sha_release",
          }),
        ]);
        expect(
          caseBindings.some((cb) =>
            String(cb.resource).includes("docs/Rules.md"),
          ),
        ).toBe(false);

        expect(recs(scenR14Sha!.repoBaselines)).toEqual([
          {
            repository: repoUri,
            sourceId: r14NewerId,
            branch: "release",
            commitSha: "sha_newer",
          },
        ]);
        const shaBindings = recs(scenR14Sha!.claimBindings);
        expect(shaBindings).toEqual([
          expect.objectContaining({
            resource: `${repoUri}@sha_release/docs/rules.md`,
            version: hashRelease,
            revision: "sha_release",
          }),
        ]);
        expect(
          shaBindings.some((cb) => String(cb.resource).includes("sha_newer")),
        ).toBe(false);

        expect(scenR14WrongCase!.repoBaselines ?? []).toEqual([]);
        expect(scenR14WrongCase!.claimBindings ?? []).toEqual([]);
        expect(asArray(scenR14WrongCase!.questions).map(String)).toContain(
          `Unresolved explicit source reference: ${uriReleaseWrongCase}`,
        );

        const r15KbId = await bApi.createKb({
          name: "R15 P1-01 And P2-01 Regression KB",
          mode: "hybrid",
          language: "en",
        });
        const r15GitId = "src_r15_p101_git";
        const r15GitRepoUri = "github://acme/r15-rel-repo";
        const r15UrlId = "src_r15_p201_url_at";
        const r16UploadId = "src_r16_p101_upload";
        const r15UrlUri = "https://example.org/@team/rules";
        const r15UrlMd =
          "# Team Scoped URL Rules\n\nPolicy served at https://example.org/@team/rules.\n";
        const r15UrlHash = new Bun.CryptoHasher("sha256")
          .update(r15UrlMd)
          .digest("hex");
        const r15GitKey = await sm.saveSourceDocument(
          r15KbId,
          {
            sourceId: r15GitId,
            markdown: mdRelease,
            pages: [{ page_number: 1, text: mdRelease }],
            contentHash: hashRelease,
            uri: r15GitRepoUri,
          },
          "r15_p101_git",
        );
        const r15UrlKey = await sm.saveSourceDocument(
          r15KbId,
          {
            sourceId: r15UrlId,
            markdown: r15UrlMd,
            pages: [{ page_number: 1, text: r15UrlMd }],
            contentHash: r15UrlHash,
            uri: r15UrlUri,
          },
          "r15_p201_url_at",
        );
        const r16UploadKey = await sm.saveSourceDocument(
          r15KbId,
          {
            sourceId: r16UploadId,
            markdown: nonGitSecret,
            pages: [{ page_number: 1, text: nonGitSecret }],
            contentHash: nonGitHash,
            uri: `doc://${r16UploadId}`,
          },
          "r16_p101_upload",
        );
        await b.runtime.db.upsertDataSource({
          id: r15GitId,
          kbId: r15KbId,
          type: "git",
          name: "r15-rel-repo",
          uri: r15GitRepoUri,
          status: "ready",
          config: { repoUrl: r15GitRepoUri, branch: "release" },
          contentHash: hashRelease,
          metadata: {
            branch: "release",
            commitSha: "sha_r15_rel",
            files: ["README.md", "docs/Rules.md", "docs/rules.md"],
            sourceDocObjectKey: r15GitKey,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: r15UrlId,
          kbId: r15KbId,
          type: "url",
          name: "r15-team-url-rules",
          uri: r15UrlUri,
          status: "ready",
          config: { url: r15UrlUri },
          contentHash: r15UrlHash,
          metadata: { sourceDocObjectKey: r15UrlKey },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        await b.runtime.db.upsertDataSource({
          id: r16UploadId,
          kbId: r15KbId,
          type: "upload",
          name: "r16-upload-only.md",
          status: "ready",
          config: {},
          contentHash: nonGitHash,
          metadata: { sourceDocObjectKey: r16UploadKey },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const r15RelRejectPage = "wiki/r15-p101-reject/rules.md";
        const r15RelAcceptPage = "wiki/r15-p101-accept/rules.md";
        const r15UrlPlainPage = "wiki/r15-p201-url-plain/rules.md";
        const r15UrlPinnedPage = "wiki/r15-p201-url-pinned/rules.md";
        const r16UrlUploadRejectPage = "wiki/r16-p101-upload-reject/rules.md";
        await bApi.putPage(
          r15KbId,
          r15RelRejectPage,
          `---\ntitle: R15 P1-01 Relative Git Reject\ntype: concept\nstatus: draft\nsources:\n  - resource: raw/docs/rules.md\n    sourceId: ${r15GitId}\n  - resource: docs/RULES.md\n    sourceId: ${r15GitId}\n---\n\n# R15 P1-01 Relative Git Reject\n\nRejects raw/ and wrong-case relative refs against manifested Git source.\n`,
        );
        await bApi.putPage(
          r15KbId,
          r15RelAcceptPage,
          `---\ntitle: R15 P1-01 Relative Git Accept\ntype: concept\nstatus: draft\nsources:\n  - resource: docs/rules.md\n    sourceId: ${r15GitId}\n---\n\n# R15 P1-01 Relative Git Accept\n\nAccepts exact relative ref docs/rules.md against manifested Git source.\n`,
        );
        await bApi.putPage(
          r15KbId,
          r15UrlPlainPage,
          `---\ntitle: R15 P2-01 URL At Plain\ntype: concept\nstatus: draft\nsources:\n  - resource: ${r15UrlUri}\n---\n\n# R15 P2-01 URL At Plain\n\nResolves URL containing @ without sourceId.\n`,
        );
        await bApi.putPage(
          r15KbId,
          r15UrlPinnedPage,
          `---\ntitle: R15 P2-01 URL At Pinned\ntype: concept\nstatus: draft\nsources:\n  - resource: ${r15UrlUri}\n    sourceId: ${r15UrlId}\n---\n\n# R15 P2-01 URL At Pinned\n\nResolves URL containing @ with matching sourceId.\n`,
        );
        await bApi.putPage(
          r15KbId,
          r16UrlUploadRejectPage,
          `---\ntitle: R16 P1-01 URL Pinned To Upload Reject\ntype: concept\nstatus: draft\nsources:\n  - resource: ${r15UrlUri}\n    sourceId: ${r16UploadId}\n---\n\n# R16 P1-01 URL Pinned To Upload Reject\n\nRejects explicit scheme URL pinned to an unrelated upload source without uri or externalUri.\n`,
        );

        const r15Kb = (await b.runtime.db.getKnowledgeBase(r15KbId))!;
        const r15Gen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          workspaceSystemPrincipal(r15Kb.workspaceId, "okf-kb/r15-regression"),
          r15Kb,
          "rev_r15_regression",
        );
        expect(r15Gen.failedWriteCount).toBe(0);
        expect(r15Gen.generatedScenarioCount).toBe(5);

        const r15Scens = recs(
          (await bApi.get(kb(r15KbId, "/scenarios"))).items,
        );
        const scenR15RelReject = r15Scens.find((item) =>
          recs(item.steps).some((st) => st.page === r15RelRejectPage),
        );
        const scenR15RelAccept = r15Scens.find((item) =>
          recs(item.steps).some((st) => st.page === r15RelAcceptPage),
        );
        const scenR15UrlPlain = r15Scens.find((item) =>
          recs(item.steps).some((st) => st.page === r15UrlPlainPage),
        );
        const scenR15UrlPinned = r15Scens.find((item) =>
          recs(item.steps).some((st) => st.page === r15UrlPinnedPage),
        );
        const scenR16UrlUploadReject = r15Scens.find((item) =>
          recs(item.steps).some((st) => st.page === r16UrlUploadRejectPage),
        );
        expect(scenR15RelReject).toBeDefined();
        expect(scenR15RelAccept).toBeDefined();
        expect(scenR15UrlPlain).toBeDefined();
        expect(scenR15UrlPinned).toBeDefined();
        expect(scenR16UrlUploadReject).toBeDefined();

        expect(scenR15RelReject!.repoBaselines ?? []).toEqual([]);
        expect(scenR15RelReject!.claimBindings ?? []).toEqual([]);
        const r15RelRejectQs = asArray(scenR15RelReject!.questions).map(String);
        expect(r15RelRejectQs).toContain(
          `Unresolved explicit source reference: raw/docs/rules.md (sourceId=${r15GitId})`,
        );
        expect(r15RelRejectQs).toContain(
          `Unresolved explicit source reference: docs/RULES.md (sourceId=${r15GitId})`,
        );

        expect(recs(scenR15RelAccept!.repoBaselines)).toEqual([
          {
            repository: r15GitRepoUri,
            sourceId: r15GitId,
            branch: "release",
            commitSha: "sha_r15_rel",
          },
        ]);
        const r15RelAcceptBindings = recs(scenR15RelAccept!.claimBindings);
        expect(r15RelAcceptBindings).toEqual([
          expect.objectContaining({
            resource: `${r15GitRepoUri}@sha_r15_rel/docs/rules.md`,
            version: hashRelease,
            revision: "sha_r15_rel",
          }),
        ]);
        expect(
          r15RelAcceptBindings.some(
            (cb) =>
              String(cb.resource).includes("README.md") ||
              String(cb.resource).includes("docs/Rules.md"),
          ),
        ).toBe(false);

        for (const urlScen of [scenR15UrlPlain!, scenR15UrlPinned!]) {
          expect(urlScen.repoBaselines ?? []).toEqual([]);
          expect(recs(urlScen.claimBindings)).toEqual([
            expect.objectContaining({
              resource: r15UrlUri,
              version: r15UrlHash,
            }),
          ]);
          const urlQs = asArray(urlScen.questions).map(String);
          expect(
            urlQs.some((q) =>
              q.includes("Unresolved explicit source reference"),
            ),
          ).toBe(false);
          expect(urlQs).not.toContain(
            "No direct source evidence matched for this scenario; please review manually and add source citations.",
          );
        }

        expect(scenR16UrlUploadReject!.repoBaselines ?? []).toEqual([]);
        expect(scenR16UrlUploadReject!.claimBindings ?? []).toEqual([]);
        expect(JSON.stringify(scenR16UrlUploadReject)).not.toContain(
          `doc://${r16UploadId}`,
        );
        expect(
          asArray(scenR16UrlUploadReject!.questions).map(String),
        ).toContain(`Unresolved explicit source reference: ${r15UrlUri}`);

        const r15EmptyPathKbId = await bApi.createKb({
          name: "R15 P1-02 Empty Files With Metadata Path KB",
          mode: "hybrid",
          language: "en",
        });
        const r15EmptyPathGitId = "src_r15_p102_empty_files_with_path";
        const r15EmptyPathRepoUri = "github://acme/r15-empty-path-repo";
        const r15EmptyPathExplicitUri = `${r15EmptyPathRepoUri}@release/docs/rules.md`;
        const r15EmptyPathKey = await sm.saveSourceDocument(
          r15EmptyPathKbId,
          {
            sourceId: r15EmptyPathGitId,
            markdown: mdRelease,
            pages: [{ page_number: 1, text: mdRelease }],
            contentHash: hashRelease,
            uri: r15EmptyPathRepoUri,
          },
          "r15_p102_empty_files_with_path",
        );
        await b.runtime.db.upsertDataSource({
          id: r15EmptyPathGitId,
          kbId: r15EmptyPathKbId,
          type: "git",
          name: "r15-empty-path-repo",
          uri: r15EmptyPathRepoUri,
          status: "ready",
          config: { repoUrl: r15EmptyPathRepoUri, branch: "release" },
          contentHash: hashRelease,
          metadata: {
            branch: "release",
            commitSha: "sha_r15_empty_path",
            files: [],
            path: "docs/rules.md",
            sourceDocObjectKey: r15EmptyPathKey,
          },
          lastSyncedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });

        const r15EmptyPathPinnedPage = "wiki/r15-p102-pinned/rules.md";
        const r15EmptyPathUnpinnedPage = "wiki/r15-p102-unpinned/rules.md";
        await bApi.putPage(
          r15EmptyPathKbId,
          r15EmptyPathPinnedPage,
          `---\ntitle: R15 P1-02 Empty Files Path Pinned\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://docs/rules.md\n    sourceId: ${r15EmptyPathGitId}\n  - resource: ${r15EmptyPathExplicitUri}\n    sourceId: ${r15EmptyPathGitId}\n---\n\n# R15 P1-02 Empty Files Path Pinned\n\nRejects repo:// and @release refs when files: [] even with metadata.path set.\n`,
        );
        await bApi.putPage(
          r15EmptyPathKbId,
          r15EmptyPathUnpinnedPage,
          `---\ntitle: R15 P1-02 Empty Files Path Unpinned\ntype: concept\nstatus: draft\nsources:\n  - resource: repo://docs/rules.md\n  - resource: ${r15EmptyPathExplicitUri}\n---\n\n# R15 P1-02 Empty Files Path Unpinned\n\nRejects unpinned repo:// and @release refs when files: [] even with metadata.path set.\n`,
        );

        const r15EmptyPathKb =
          (await b.runtime.db.getKnowledgeBase(r15EmptyPathKbId))!;
        const r15EmptyPathGen = await autoGenerateScenariosForKb(
          b.runtime.kbService,
          workspaceSystemPrincipal(
            r15EmptyPathKb.workspaceId,
            "okf-kb/r15-p102",
          ),
          r15EmptyPathKb,
          "rev_r15_p102",
        );
        expect(r15EmptyPathGen.failedWriteCount).toBe(0);
        expect(r15EmptyPathGen.generatedScenarioCount).toBe(2);

        const r15EmptyPathScens = recs(
          (await bApi.get(kb(r15EmptyPathKbId, "/scenarios"))).items,
        );
        expect(r15EmptyPathScens).toHaveLength(2);
        for (const scen of r15EmptyPathScens) {
          expect(scen.repoBaselines ?? []).toEqual([]);
          expect(scen.claimBindings ?? []).toEqual([]);
          const qs = asArray(scen.questions).map(String);
          expect(qs).toContain(
            "Unresolved explicit source reference: repo://docs/rules.md",
          );
          expect(qs).toContain(
            `Unresolved explicit source reference: ${r15EmptyPathExplicitUri}`,
          );
        }
      },
    );

    test(
      "Wave 4 web-crawl: SSRF guard, redirect/scope denial, depth-0, BFS order, incremental sync, maxPageBytes, page_budget non-retry, and deletion reconciliation",
      { timeout: 90_000 },
      async () => {
        let guideRevision = 1;
        let removableExists = true;
        let includeOversizedLink = false;
        let includeChunkedOversizedLink = false;
        let includeBadRedirects = false;
        let flakySeedMode:
          | "html"
          | "json"
          | "empty"
          | "blank-heading"
          | "title-only-spa"
          | "hidden-loading" = "html";
        let retryChildFail = false;
        let slowRedirectMaxHop = 0;
        const seenTokenQueries: string[] = [];

        const disallowedUp = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch() {
            return new Response(
              "<!doctype html><html><head><title>Outside Host</title></head><body><h1>Outside</h1><p>Should never be crawled.</p></body></html>",
              { headers: { "Content-Type": "text/html; charset=utf-8" } },
            );
          },
        });
        const site = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const urlObj = new URL(req.url);
            const p = urlObj.pathname;
            const html = (title: string, body: string) =>
              new Response(
                `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`,
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            if (p === "/docs/start.html") {
              const extra = [
                includeOversizedLink
                  ? '<a href="/docs/oversized.html">Oversized</a>'
                  : "",
                includeChunkedOversizedLink
                  ? '<a href="/docs/chunked-oversized.html">Chunked Oversized</a>'
                  : "",
                includeBadRedirects
                  ? '<a href="/docs/redirect-bad-host">Bad Host</a><a href="/docs/redirect-bad-path">Bad Path</a>'
                  : "",
              ].join("");
              return html(
                "Docs Start",
                `<h1>Docs Start</h1><p>Root documentation hub.</p><nav><a href="/docs/zeta.html">Zeta</a><a href="/docs/alpha.html">Alpha</a><a href="/docs/guide.html">Guide</a><a href="/docs/redirect-allowed">Redirect Allowed</a><a href="/docs/asset.json">Asset</a><a href="/docs/removable.html">Removable</a>${extra}</nav>`,
              );
            }
            if (p === "/docs/alpha.html") {
              return html(
                "Alpha Reference",
                '<h1>Alpha Reference</h1><p>Alpha details linking to deep leaf.</p><a href="/docs/deep/leaf.html">Deep Leaf</a>',
              );
            }
            if (p === "/docs/guide.html") {
              return html(
                "Operations Guide",
                `<h1>Operations Guide</h1><h2>Revision Policy</h2><p>Guide revision ${guideRevision} enforces deterministic crawl checkpoints.</p>`,
              );
            }
            if (p === "/docs/zeta.html") {
              return html(
                "Zeta Appendix",
                "<h1>Zeta Appendix</h1><p>Appendix page ordered after guide.</p>",
              );
            }
            if (p === "/docs/empty.html") {
              return new Response(
                '<!doctype html><html><head><script>console.log("spa")</script><style>body{}</style></head><body><div id="root"></div></body></html>',
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            }
            if (p === "/docs/blank-heading.html") {
              return new Response("<h1>   </h1>", {
                headers: { "Content-Type": "text/html; charset=utf-8" },
              });
            }
            if (p === "/docs/title-only-spa.html") {
              return new Response(
                '<html><head><title>Docs</title></head><body><div id="root"></div></body></html>',
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            }
            if (p === "/docs/hidden-loading.html") {
              return new Response("<div hidden>Loading...</div>", {
                headers: { "Content-Type": "text/html; charset=utf-8" },
              });
            }
            if (p === "/docs/omitted-head-end.html") {
              return new Response(
                "<head><title>Docs</title><h1>Getting started</h1>",
                {
                  headers: { "Content-Type": "text/html; charset=utf-8" },
                },
              );
            }
            if (p === "/docs/hidden-p-optional-end.html") {
              return new Response(
                "<body><p hidden>Loading...<h1>Getting started</h1></body>",
                {
                  headers: { "Content-Type": "text/html; charset=utf-8" },
                },
              );
            }
            if (p === "/docs/hidden-li-optional-end.html") {
              return new Response("<ul><li hidden>One<li>Two</ul>", {
                headers: { "Content-Type": "text/html; charset=utf-8" },
              });
            }
            if (p === "/docs/flaky-seed.html") {
              if (flakySeedMode === "json") {
                return Response.json({ kind: "unexpected-non-html-seed" });
              }
              if (flakySeedMode === "empty") {
                return new Response(
                  '<!doctype html><html><head><script>void 0</script></head><body><div id="app"></div></body></html>',
                  { headers: { "Content-Type": "text/html; charset=utf-8" } },
                );
              }
              if (flakySeedMode === "blank-heading") {
                return new Response("<h1>   </h1>", {
                  headers: { "Content-Type": "text/html; charset=utf-8" },
                });
              }
              if (flakySeedMode === "title-only-spa") {
                return new Response(
                  '<html><head><title>Docs</title></head><body><div id="root"></div></body></html>',
                  { headers: { "Content-Type": "text/html; charset=utf-8" } },
                );
              }
              if (flakySeedMode === "hidden-loading") {
                return new Response("<div hidden>Loading...</div>", {
                  headers: { "Content-Type": "text/html; charset=utf-8" },
                });
              }
              return html(
                "Flaky Seed",
                "<h1>Flaky Seed</h1><p>Healthy HTML seed preserved when later syncs degrade.</p>",
              );
            }
            if (p === "/docs/token-guide.html") {
              seenTokenQueries.push(urlObj.search);
              return html(
                "Token Guide",
                "<h1>Token Guide</h1><p>Authenticated documentation fetched with query credentials.</p>",
              );
            }
            if (p === "/docs/chunked-oversized.html") {
              let sent = 0;
              const chunks = [
                `<!doctype html><html><head><title>Chunked Oversized</title></head><body><p>${"A".repeat(2500)}`,
                `${"B".repeat(2500)}</p></body></html>`,
              ];
              return new Response(
                new ReadableStream({
                  pull(controller) {
                    if (sent < chunks.length) {
                      controller.enqueue(
                        new TextEncoder().encode(chunks[sent++]!),
                      );
                    } else {
                      controller.close();
                    }
                  },
                }),
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            }
            if (p.startsWith("/docs/slow-redirect/")) {
              const hop = Number(p.slice("/docs/slow-redirect/".length));
              slowRedirectMaxHop = Math.max(slowRedirectMaxHop, hop);
              await Bun.sleep(350);
              if (hop < 4) {
                return new Response(null, {
                  status: 302,
                  headers: { Location: `/docs/slow-redirect/${hop + 1}` },
                });
              }
              return html(
                "Slow Redirect Target",
                "<h1>Slow Redirect Target</h1><p>Should not be reached within shared timeout.</p>",
              );
            }
            if (p === "/retry/index.html") {
              return html(
                "Retry Root",
                '<h1>Retry Root</h1><p>Unchanged root linking to transient child.</p><a href="/retry/child.html">Child</a>',
              );
            }
            if (p === "/retry/child.html") {
              return retryChildFail
                ? new Response("Service Unavailable", { status: 503 })
                : html(
                    "Retry Child",
                    "<h1>Retry Child</h1><p>Recovered after transient 503 outage.</p>",
                  );
            }
            if (p === "/docs/redirect-allowed") {
              return new Response(null, {
                status: 302,
                headers: { Location: "/docs/redirect-target.html" },
              });
            }
            if (p === "/docs/redirect-target.html") {
              return html(
                "Redirect Allowed Target",
                "<h1>Redirect Allowed Target</h1><p>Reached through an in-scope redirect.</p>",
              );
            }
            if (p === "/docs/redirect-bad-path") {
              return new Response(null, {
                status: 302,
                headers: { Location: "/private/secret.html" },
              });
            }
            if (p === "/private/secret.html") {
              return html(
                "Private Secret",
                "<h1>Private Secret</h1><p>Must never be crawled outside prefix.</p>",
              );
            }
            if (p === "/docs/redirect-bad-host") {
              return new Response(null, {
                status: 302,
                headers: {
                  Location: `http://127.0.0.1:${disallowedUp.port}/outside.html`,
                },
              });
            }
            if (p === "/docs/asset.json") {
              return Response.json({ kind: "non-html-asset" });
            }
            if (p === "/docs/oversized.html") {
              return html(
                "Oversized Page",
                `<h1>Oversized</h1><p>${"X".repeat(6000)}</p>`,
              );
            }
            if (p === "/docs/removable.html") {
              return removableExists
                ? html(
                    "Removable Page",
                    "<h1>Removable Page</h1><p>Present on round one and removed on round two.</p>",
                  )
                : new Response("Not Found", { status: 404 });
            }
            if (p === "/docs/deep/leaf.html") {
              return html(
                "Deep Leaf",
                "<h1>Deep Leaf</h1><p>Depth two documentation page.</p>",
              );
            }
            return new Response("Not Found", { status: 404 });
          },
        });

        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        const origin = `http://127.0.0.1:${site.port}`;
        const startUrl = `${origin}/docs/start.html`;

        try {
          process.env.ALLOW_PRIVATE_NETWORK_FETCH = "false";
          try {
            const ipErr = await assertSafeOutboundUrl(startUrl).then(
              () => null,
              (err: unknown) => err,
            );
            expect(ipErr instanceof Error).toBe(true);
            expect(String(ipErr)).toMatch(/Blocked outbound request/u);
            const localErr = await assertSafeOutboundUrl(
              `http://localhost:${site.port}/docs/start.html`,
            ).then(
              () => null,
              (err: unknown) => err,
            );
            expect(localErr instanceof Error).toBe(true);
            expect(String(localErr)).toMatch(/Blocked outbound request/u);
            const blockedIpTest = await webCrawlConnectorPlugin.testConnection(
              webCrawlConnectorPlugin.validateConfig({ seedUrls: [startUrl] }),
            );
            expect(blockedIpTest.ok).toBe(false);
            expect(String(blockedIpTest.message)).toMatch(
              /Blocked outbound request/u,
            );
            const blockedLocalTest =
              await webCrawlConnectorPlugin.testConnection(
                webCrawlConnectorPlugin.validateConfig({
                  seedUrls: [`http://localhost:${site.port}/docs/start.html`],
                }),
              );
            expect(blockedLocalTest.ok).toBe(false);
            expect(String(blockedLocalTest.message)).toMatch(
              /Blocked outbound request/u,
            );
          } finally {
            if (prevAllowPrivate === undefined) {
              delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
            } else {
              process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
            }
          }

          process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";

          const badHostTest = await webCrawlConnectorPlugin.testConnection(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [`${origin}/docs/redirect-bad-host`],
              allowedPathPrefixes: ["/docs"],
            }),
          );
          expect(badHostTest.ok).toBe(false);
          expect(String(badHostTest.message)).toContain("outside allowedHosts");

          const badPathTest = await webCrawlConnectorPlugin.testConnection(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [`${origin}/docs/redirect-bad-path`],
              allowedPathPrefixes: ["/docs"],
            }),
          );
          expect(badPathTest.ok).toBe(false);
          expect(String(badPathTest.message)).toContain(
            "outside allowedPathPrefixes",
          );

          const goodRedirectTest = await webCrawlConnectorPlugin.testConnection(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [`${origin}/docs/redirect-allowed`],
              allowedPathPrefixes: ["/docs"],
            }),
          );
          expect(goodRedirectTest.ok).toBe(true);

          includeBadRedirects = true;
          const badRedirectFetch = await webCrawlConnectorPlugin.fetchChanges(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [startUrl],
              allowedPathPrefixes: ["/docs"],
              maxDepth: 1,
              maxPages: 20,
            }),
            null,
            "full",
          );
          includeBadRedirects = false;
          expect(badRedirectFetch.truncated).toBe(true);
          expect(badRedirectFetch.truncationReason).toBe("transient_failure");
          const badRedirectUris = badRedirectFetch.added.map(
            (i) => i.externalUri,
          );
          expect(
            badRedirectUris.some(
              (u) => u.includes("/private/") || u.includes("/outside.html"),
            ),
          ).toBe(false);

          const depthZero = await webCrawlConnectorPlugin.fetchChanges(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [startUrl],
              allowedPathPrefixes: ["/docs"],
              maxDepth: 0,
              maxPages: 10,
            }),
            null,
            "full",
          );
          expect(depthZero.truncated).toBe(false);
          expect(depthZero.added.map((i) => i.externalUri)).toEqual([startUrl]);
          expect(depthZero.presentExternalUris).toEqual([startUrl]);

          const bfsResult = await webCrawlConnectorPlugin.fetchChanges(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [startUrl],
              allowedPathPrefixes: ["/docs"],
              maxDepth: 2,
              maxPages: 20,
            }),
            null,
            "full",
          );
          expect(bfsResult.truncated).toBe(false);
          expect(
            bfsResult.added.map((i) => new URL(i.externalUri).pathname),
          ).toEqual([
            "/docs/start.html",
            "/docs/alpha.html",
            "/docs/guide.html",
            "/docs/redirect-target.html",
            "/docs/removable.html",
            "/docs/zeta.html",
            "/docs/deep/leaf.html",
          ]);

          includeOversizedLink = true;
          const oversizedFetch = await webCrawlConnectorPlugin.fetchChanges(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [startUrl],
              allowedPathPrefixes: ["/docs"],
              maxDepth: 1,
              maxPages: 20,
              maxPageBytes: 4096,
            }),
            null,
            "full",
          );
          includeOversizedLink = false;
          expect(oversizedFetch.truncated).toBe(true);
          expect(oversizedFetch.truncationReason).toBe("transient_failure");
          expect(
            oversizedFetch.added.some((i) =>
              i.externalUri.includes("/docs/oversized.html"),
            ),
          ).toBe(false);

          const chunkedErr = await safeFetchWithPolicy(
            `${origin}/docs/chunked-oversized.html`,
            { maxBytes: 4096 },
          ).then(
            () => null,
            (err: unknown) => err,
          );
          expect(chunkedErr instanceof Error).toBe(true);
          expect(String(chunkedErr)).toContain(
            "Response body exceeded limit of 4096 bytes",
          );
          expect(String(chunkedErr)).not.toContain("Content-Length");

          includeChunkedOversizedLink = true;
          const chunkedOversizedFetch =
            await webCrawlConnectorPlugin.fetchChanges(
              webCrawlConnectorPlugin.validateConfig({
                seedUrls: [startUrl],
                allowedPathPrefixes: ["/docs"],
                maxDepth: 1,
                maxPages: 20,
                maxPageBytes: 4096,
              }),
              null,
              "full",
            );
          includeChunkedOversizedLink = false;
          expect(chunkedOversizedFetch.truncated).toBe(true);
          expect(chunkedOversizedFetch.truncationReason).toBe(
            "transient_failure",
          );
          expect(
            chunkedOversizedFetch.added.some((i) =>
              i.externalUri.includes("/docs/chunked-oversized.html"),
            ),
          ).toBe(false);

          slowRedirectMaxHop = 0;
          const redirectTimeoutErr = await safeFetchWithPolicy(
            `${origin}/docs/slow-redirect/1`,
            { timeoutMs: 1000, maxRedirects: 5 },
          ).then(
            () => null,
            (err: unknown) => err,
          );
          expect(redirectTimeoutErr instanceof Error).toBe(true);
          expect(slowRedirectMaxHop).toBeLessThan(4);

          slowRedirectMaxHop = 0;
          const redirectTimeoutTest =
            await webCrawlConnectorPlugin.testConnection(
              webCrawlConnectorPlugin.validateConfig({
                seedUrls: [`${origin}/docs/slow-redirect/1`],
                allowedPathPrefixes: ["/docs"],
                timeoutMs: 1000,
              }),
            );
          expect(redirectTimeoutTest.ok).toBe(false);
          expect(slowRedirectMaxHop).toBeLessThan(4);

          const invalidPortConfigs = [
            {
              seedUrls: ["http://example.org/docs/"],
              allowedHosts: ["example.org:443"],
            },
            {
              seedUrls: ["https://example.org:8443/docs/"],
              allowedHosts: ["example.org:443"],
            },
            {
              seedUrls: ["https://example.org/docs/"],
              allowedHosts: ["example.org:80"],
            },
            {
              seedUrls: ["http://example.org:8080/docs/"],
              allowedHosts: ["example.org:80"],
            },
          ];
          const httpsDefaultPortCfg = webCrawlConnectorPlugin.validateConfig({
            seedUrls: ["https://example.org/docs/"],
            allowedHosts: ["example.org:443"],
          });
          expect(httpsDefaultPortCfg.allowedHosts).toEqual(["example.org:443"]);
          expect(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: ["https://example.org:443/docs/"],
              allowedHosts: ["example.org:443"],
            }).allowedHosts,
          ).toEqual(["example.org:443"]);
          const httpDefaultPortCfg = webCrawlConnectorPlugin.validateConfig({
            seedUrls: ["http://example.org/docs/"],
            allowedHosts: ["example.org:80"],
          });
          expect(httpDefaultPortCfg.allowedHosts).toEqual(["example.org:80"]);
          expect(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: ["http://example.org:80/docs/"],
              allowedHosts: ["example.org:80"],
            }).allowedHosts,
          ).toEqual(["example.org:80"]);
          for (const badCfg of invalidPortConfigs) {
            const portErr = await Promise.resolve()
              .then(() => webCrawlConnectorPlugin.validateConfig(badCfg))
              .then(
                () => null,
                (err: unknown) => err,
              );
            expect(portErr instanceof Error).toBe(true);
            expect(String(portErr)).toMatch(/outside allowedHosts/u);
          }

          for (const unusablePath of [
            "/docs/empty.html",
            "/docs/blank-heading.html",
            "/docs/title-only-spa.html",
            "/docs/hidden-loading.html",
          ]) {
            const unusableErr = await webCrawlConnectorPlugin
              .fetchChanges(
                webCrawlConnectorPlugin.validateConfig({
                  seedUrls: [`${origin}${unusablePath}`],
                  allowedPathPrefixes: ["/docs"],
                  maxDepth: 0,
                  maxPages: 5,
                }),
                null,
                "full",
              )
              .then(
                () => null,
                (err: unknown) => err,
              );
            expect(unusableErr instanceof Error).toBe(true);
            expect(String(unusableErr)).toContain("no usable seed URL");
            expect(String(unusableErr)).toContain("Empty HTML content");
          }

          const mixedNonHtmlFetch = await webCrawlConnectorPlugin.fetchChanges(
            webCrawlConnectorPlugin.validateConfig({
              seedUrls: [startUrl, `${origin}/docs/asset.json`],
              allowedPathPrefixes: ["/docs"],
              maxDepth: 0,
              maxPages: 5,
            }),
            null,
            "full",
          );
          expect(mixedNonHtmlFetch.truncated).toBe(true);
          expect(mixedNonHtmlFetch.truncationReason).toBe("transient_failure");
          expect(mixedNonHtmlFetch.presentExternalUris).toBeUndefined();
          expect(mixedNonHtmlFetch.added.map((i) => i.externalUri)).toEqual([
            startUrl,
          ]);

          const preservedCursor = {
            version: 1,
            items: { prev_seed: "prev_hash" },
          };
          for (const unusablePath of [
            "/docs/empty.html",
            "/docs/blank-heading.html",
            "/docs/title-only-spa.html",
            "/docs/hidden-loading.html",
          ]) {
            const mixedUnusableFetch =
              await webCrawlConnectorPlugin.fetchChanges(
                webCrawlConnectorPlugin.validateConfig({
                  seedUrls: [startUrl, `${origin}${unusablePath}`],
                  allowedPathPrefixes: ["/docs"],
                  maxDepth: 0,
                  maxPages: 5,
                }),
                preservedCursor,
                "full",
              );
            expect(mixedUnusableFetch.truncated).toBe(true);
            expect(mixedUnusableFetch.truncationReason).toBe(
              "transient_failure",
            );
            expect(mixedUnusableFetch.presentExternalUris).toBeUndefined();
            expect(mixedUnusableFetch.nextCursor).toEqual(preservedCursor);
            expect(mixedUnusableFetch.added.map((i) => i.externalUri)).toEqual([
              startUrl,
            ]);
          }

          const omittedHeadEndFetch =
            await webCrawlConnectorPlugin.fetchChanges(
              webCrawlConnectorPlugin.validateConfig({
                seedUrls: [`${origin}/docs/omitted-head-end.html`],
                allowedPathPrefixes: ["/docs"],
                maxDepth: 0,
                maxPages: 5,
              }),
              null,
              "full",
            );
          expect(omittedHeadEndFetch.truncated).toBe(false);
          expect(omittedHeadEndFetch.added).toHaveLength(1);
          expect(omittedHeadEndFetch.added[0]?.externalUri).toBe(
            `${origin}/docs/omitted-head-end.html`,
          );
          expect(omittedHeadEndFetch.added[0]?.title).toBe("Docs");
          expect(omittedHeadEndFetch.added[0]?.content).toContain(
            "Getting started",
          );

          for (const [usablePath, expectedContent] of [
            ["/docs/hidden-p-optional-end.html", "Getting started"],
            ["/docs/hidden-li-optional-end.html", "Two"],
          ] as const) {
            const usableFetch = await webCrawlConnectorPlugin.fetchChanges(
              webCrawlConnectorPlugin.validateConfig({
                seedUrls: [`${origin}${usablePath}`],
                allowedPathPrefixes: ["/docs"],
                maxDepth: 0,
                maxPages: 5,
              }),
              null,
              "full",
            );
            expect(usableFetch.truncated).toBe(false);
            expect(usableFetch.added).toHaveLength(1);
            expect(usableFetch.added[0]?.externalUri).toBe(
              `${origin}${usablePath}`,
            );
            expect(usableFetch.presentExternalUris).toEqual([
              `${origin}${usablePath}`,
            ]);
            expect(usableFetch.added[0]?.content).toContain(expectedContent);
          }

          const b = await harness.boot("okfkb-e2e-w4-webcrawl-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const waitJob = async (jobId: string) => {
            for (const end = Date.now() + 20_000; Date.now() < end;) {
              const job = asRecord(
                (await bApi.get(`/api/v1/jobs/${jobId}`)).job,
              );
              if (job.status === "complete" || job.status === "failed") {
                return job;
              }
              await Bun.sleep(100);
            }
            throw new Error(`Timed out waiting for compile job ${jobId}`);
          };

          const crawlKbId = await bApi.createKb({
            name: "Web Crawl Lifecycle KB",
            mode: "docs",
            language: "en",
          });
          const conn = asRecord(
            (
              await bApi.post(
                kb(crawlKbId, "/sync-connections"),
                {
                  type: "web-crawl",
                  name: "Fixture Docs Crawl",
                  syncMode: "incremental",
                  autoCompile: true,
                  autoGenerateScenarios: false,
                  syncDeletions: true,
                  config: {
                    seedUrls: [startUrl],
                    allowedPathPrefixes: ["/docs"],
                    maxDepth: 2,
                    maxPages: 20,
                  },
                },
                201,
              )
            ).connection,
          );
          const connId = String(conn.id);
          const connPath = kb(crawlKbId, `/sync-connections/${connId}`);

          const run1 = asRecord(
            (await bApi.post(`${connPath}/run`, {})).syncRun,
          );
          expect(run1.status).toBe("success");
          expect(run1.itemsAdded).toBe(7);
          expect(run1.itemsUpdated).toBe(0);
          expect(run1.itemsDeleted).toBe(0);
          expect(typeof run1.compileJobId).toBe("string");
          expect((await waitJob(String(run1.compileJobId))).status).toBe(
            "complete",
          );

          const run2 = asRecord(
            (await bApi.post(`${connPath}/run`, {})).syncRun,
          );
          expect(run2.status).toBe("success");
          expect(run2.itemsAdded).toBe(0);
          expect(run2.itemsUpdated).toBe(0);
          expect(run2.itemsDeleted).toBe(0);
          expect(run2.itemsSkipped).toBe(7);

          guideRevision = 2;
          const run3 = asRecord(
            (await bApi.post(`${connPath}/run`, {})).syncRun,
          );
          expect(run3.status).toBe("success");
          expect(run3.itemsAdded).toBe(0);
          expect(run3.itemsUpdated).toBe(1);
          expect(run3.itemsDeleted).toBe(0);
          expect(run3.itemsSkipped).toBe(6);
          expect(typeof run3.compileJobId).toBe("string");
          expect((await waitJob(String(run3.compileJobId))).status).toBe(
            "complete",
          );

          removableExists = false;
          guideRevision = 3;
          await bApi.patch(connPath, { config: { maxPages: 4 } });
          const run4 = asRecord(
            (await bApi.post(`${connPath}/run`, {})).syncRun,
          );
          expect(run4.status).toBe("partial");
          expect(run4.itemsUpdated).toBe(1);
          expect(run4.itemsDeleted).toBe(0);

          const connAfterBudget = recs(
            (await bApi.get(kb(crawlKbId, "/sync-connections"))).connections,
          ).find((c) => c.id === connId);
          expect(connAfterBudget?.lastSyncStatus).toBe("partial");
          expect(asRecord(connAfterBudget?.lastSyncSummary).truncated).toBe(
            true,
          );
          expect(
            asRecord(connAfterBudget?.lastSyncSummary).truncationReason,
          ).toBe("page_budget");

          const sourcesAfterBudget = recs(
            (await bApi.get(kb(crawlKbId, "/sources"))).sources,
          );
          expect(sourcesAfterBudget).toHaveLength(7);
          expect(
            sourcesAfterBudget.some((s) =>
              String(s.uri).endsWith("/docs/removable.html"),
            ),
          ).toBe(true);

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 3_600_000),
            ),
          ).toBe(0);

          const staleConnBeforeRaise =
            await b.runtime.db.getExternalSyncConnection(crawlKbId, connId);
          expect(staleConnBeforeRaise).not.toBeNull();
          const staleEncryptedConfig = staleConnBeforeRaise!.encryptedConfig;

          const raisedConn = asRecord(
            (await bApi.patch(connPath, { config: { maxPages: 20 } }))
              .connection,
          );
          const raisedSummary = asRecord(raisedConn.lastSyncSummary);
          expect(raisedSummary.truncationReason).toBeUndefined();
          expect(raisedSummary.needsReconcile).toBe(true);
          expect(raisedSummary.needsRetry).toBe(true);

          const raisedStored = await b.runtime.db.getExternalSyncConnection(
            crawlKbId,
            connId,
          );
          expect(raisedStored?.encryptedConfig).not.toBe(staleEncryptedConfig);

          await b.runtime.db.updateExternalSyncConnectionOutcome(
            crawlKbId,
            connId,
            {
              expectedEncryptedConfig: staleEncryptedConfig,
              lastSyncAt: new Date().toISOString(),
              lastSyncStatus: "partial",
              updateCursor: false,
              clearNeedsReconcile: true,
              lastSyncSummary: {
                itemsAdded: 0,
                itemsUpdated: 0,
                itemsDeleted: 0,
                itemsSkipped: 4,
                driftIssueCount: 0,
                compileJobId: null,
                truncated: true,
                truncationReason: "page_budget",
                totalDiscovered: 7,
              },
              errorMessage: null,
              markError: false,
              clearError: true,
            },
          );
          const afterStaleOutcome =
            await b.runtime.db.getExternalSyncConnection(crawlKbId, connId);
          expect(afterStaleOutcome?.needsReconcile).toBe(true);
          expect(
            afterStaleOutcome?.lastSyncSummary?.truncationReason,
          ).toBeUndefined();
          expect(afterStaleOutcome?.lastSyncSummary?.needsReconcile).toBe(true);
          expect(afterStaleOutcome?.lastSyncSummary?.needsRetry).toBe(true);

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 3_600_000),
            ),
          ).toBe(1);

          const waitLatestLog = async (
            targetConnPath: string,
            prevLogId: string,
          ) => {
            for (const end = Date.now() + 20_000; Date.now() < end;) {
              const latest = recs(
                (await bApi.get(`${targetConnPath}/logs?page=1&pageSize=1`))
                  .logs,
              )[0];
              if (
                latest &&
                String(latest.id) !== prevLogId &&
                latest.status !== "running"
              ) {
                return latest;
              }
              await Bun.sleep(100);
            }
            throw new Error(
              `Timed out waiting for scheduled recovery run on ${targetConnPath}`,
            );
          };

          const run5 = await waitLatestLog(connPath, String(run4.id));
          expect(run5.status).toBe("success");
          expect(run5.itemsDeleted).toBe(1);
          expect(typeof run5.compileJobId).toBe("string");
          expect((await waitJob(String(run5.compileJobId))).status).toBe(
            "complete",
          );

          const sourcesAfterReconcile = recs(
            (await bApi.get(kb(crawlKbId, "/sources"))).sources,
          );
          expect(sourcesAfterReconcile).toHaveLength(6);
          expect(
            sourcesAfterReconcile.some((s) =>
              String(s.uri).endsWith("/docs/removable.html"),
            ),
          ).toBe(false);
          const connAfterReconcile = recs(
            (await bApi.get(kb(crawlKbId, "/sync-connections"))).connections,
          ).find((c) => c.id === connId);
          expect(connAfterReconcile?.lastSyncStatus).toBe("success");
          expect(asRecord(connAfterReconcile?.lastSyncSummary).truncated).toBe(
            false,
          );
          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 7_200_000),
            ),
          ).toBe(0);

          const retryKbId = await bApi.createKb({
            name: "Web Crawl Transient Retry KB",
            mode: "docs",
            language: "en",
          });
          const retryConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(retryKbId, "/sync-connections"),
                  {
                    type: "web-crawl",
                    name: "Zero Mutation Retry Crawl",
                    syncMode: "incremental",
                    syncSchedule: null,
                    autoCompile: false,
                    autoGenerateScenarios: false,
                    syncDeletions: true,
                    config: {
                      seedUrls: [`${origin}/retry/index.html`],
                      allowedPathPrefixes: ["/retry"],
                      maxDepth: 1,
                      maxPages: 10,
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const retryConnPath = kb(
            retryKbId,
            `/sync-connections/${retryConnId}`,
          );
          const retryRun1 = asRecord(
            (await bApi.post(`${retryConnPath}/run`, {})).syncRun,
          );
          expect(retryRun1.status).toBe("success");
          expect(retryRun1.itemsAdded).toBe(2);

          retryChildFail = true;
          const retryRun2 = asRecord(
            (await bApi.post(`${retryConnPath}/run`, {})).syncRun,
          );
          expect(retryRun2.status).toBe("partial");
          expect(retryRun2.itemsAdded).toBe(0);
          expect(retryRun2.itemsUpdated).toBe(0);
          expect(retryRun2.itemsDeleted).toBe(0);
          expect(retryRun2.itemsSkipped).toBe(1);

          const retryConnPartial = recs(
            (await bApi.get(kb(retryKbId, "/sync-connections"))).connections,
          ).find((c) => c.id === retryConnId);
          expect(retryConnPartial?.lastSyncStatus).toBe("partial");
          expect(
            asRecord(retryConnPartial?.lastSyncSummary).truncationReason,
          ).toBe("transient_failure");
          expect(asRecord(retryConnPartial?.lastSyncSummary).needsRetry).toBe(
            true,
          );

          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 60_000),
            ),
          ).toBe(0);

          retryChildFail = false;
          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 6 * 60_000),
            ),
          ).toBe(1);

          const retryRun3 = await waitLatestLog(
            retryConnPath,
            String(retryRun2.id),
          );
          expect(retryRun3.status).toBe("success");
          const retryConnRecovered = recs(
            (await bApi.get(kb(retryKbId, "/sync-connections"))).connections,
          ).find((c) => c.id === retryConnId);
          expect(retryConnRecovered?.lastSyncStatus).toBe("success");
          expect(asRecord(retryConnRecovered?.lastSyncSummary).truncated).toBe(
            false,
          );
          expect(
            asRecord(retryConnRecovered?.lastSyncSummary).truncationReason,
          ).toBeUndefined();
          expect(
            await b.runtime.syncService.tickScheduledSyncs(
              new Date(Date.now() + 12 * 60_000),
            ),
          ).toBe(0);

          const mixedKbId = await bApi.createKb({
            name: "Web Crawl Unusable Seed Preservation KB",
            mode: "docs",
            language: "en",
          });
          flakySeedMode = "html";
          const mixedConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(mixedKbId, "/sync-connections"),
                  {
                    type: "web-crawl",
                    name: "Mixed Seed Preservation Crawl",
                    syncMode: "incremental",
                    autoCompile: false,
                    autoGenerateScenarios: false,
                    syncDeletions: true,
                    config: {
                      seedUrls: [startUrl, `${origin}/docs/flaky-seed.html`],
                      allowedPathPrefixes: ["/docs"],
                      maxDepth: 0,
                      maxPages: 5,
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const mixedConnPath = kb(
            mixedKbId,
            `/sync-connections/${mixedConnId}`,
          );
          const mixedRun1 = asRecord(
            (await bApi.post(`${mixedConnPath}/run`, {})).syncRun,
          );
          expect(mixedRun1.status).toBe("success");
          expect(mixedRun1.itemsAdded).toBe(2);

          flakySeedMode = "json";
          const mixedRun2 = asRecord(
            (await bApi.post(`${mixedConnPath}/run`, {})).syncRun,
          );
          expect(mixedRun2.status).toBe("partial");
          expect(mixedRun2.itemsDeleted).toBe(0);
          const mixedConnAfterJson = recs(
            (await bApi.get(kb(mixedKbId, "/sync-connections"))).connections,
          ).find((c) => c.id === mixedConnId);
          expect(
            asRecord(mixedConnAfterJson?.lastSyncSummary).truncationReason,
          ).toBe("transient_failure");
          const sourcesAfterNonHtmlSeed = recs(
            (await bApi.get(kb(mixedKbId, "/sources"))).sources,
          );
          expect(sourcesAfterNonHtmlSeed).toHaveLength(2);
          expect(
            sourcesAfterNonHtmlSeed.some((s) =>
              String(s.uri).endsWith("/docs/flaky-seed.html"),
            ),
          ).toBe(true);

          for (const degradedMode of [
            "empty",
            "blank-heading",
            "title-only-spa",
            "hidden-loading",
          ] as const) {
            flakySeedMode = degradedMode;
            const degradedRun = asRecord(
              (await bApi.post(`${mixedConnPath}/run`, {})).syncRun,
            );
            expect(degradedRun.status).toBe("partial");
            expect(degradedRun.itemsDeleted).toBe(0);
            const degradedConn = recs(
              (await bApi.get(kb(mixedKbId, "/sync-connections"))).connections,
            ).find((c) => c.id === mixedConnId);
            expect(
              asRecord(degradedConn?.lastSyncSummary).truncationReason,
            ).toBe("transient_failure");
            const remainingSources = recs(
              (await bApi.get(kb(mixedKbId, "/sources"))).sources,
            );
            expect(remainingSources).toHaveLength(2);
            expect(
              remainingSources.some((s) =>
                String(s.uri).endsWith("/docs/flaky-seed.html"),
              ),
            ).toBe(true);
          }
          await bApi.patch(mixedConnPath, { status: "paused" });

          const secretQueryToken = "secret_query_val_999";
          const compactAuthKey = "compact_secret_777";
          const secretKbId = await bApi.createKb({
            name: "Web Crawl Query Redaction KB",
            mode: "docs",
            language: "en",
          });
          const secretConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(secretKbId, "/sync-connections"),
                  {
                    type: "web-crawl",
                    name: "Query Credential Redaction Crawl",
                    syncMode: "incremental",
                    autoCompile: false,
                    autoGenerateScenarios: false,
                    syncDeletions: true,
                    config: {
                      seedUrls: [
                        `${origin}/docs/token-guide.html?token=${secretQueryToken}&tab=overview`,
                        `${origin}/docs/token-guide.html?authkey=${compactAuthKey}&tab=compact`,
                      ],
                      allowedPathPrefixes: ["/docs"],
                      maxDepth: 0,
                      maxPages: 5,
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const secretConnPath = kb(
            secretKbId,
            `/sync-connections/${secretConnId}`,
          );
          const secretRun1 = asRecord(
            (await bApi.post(`${secretConnPath}/run`, {})).syncRun,
          );
          expect(secretRun1.status).toBe("success");
          expect(secretRun1.itemsAdded).toBe(2);
          expect(seenTokenQueries).toContain(
            `?token=${secretQueryToken}&tab=overview`,
          );
          expect(seenTokenQueries).toContain(
            `?authkey=${compactAuthKey}&tab=compact`,
          );

          const dbSources = await b.runtime.db.listDataSources(secretKbId);
          expect(dbSources).toHaveLength(2);
          for (const dbSource of dbSources) {
            expect(JSON.stringify(dbSource)).not.toContain(secretQueryToken);
            expect(JSON.stringify(dbSource)).not.toContain(compactAuthKey);
            expect(String(dbSource.uri)).not.toContain("authkey=");
            expect(String(dbSource.uri)).toContain("_redacted=");
            expect(String(dbSource.metadata.url)).not.toContain(
              secretQueryToken,
            );
            expect(String(dbSource.metadata.url)).not.toContain(compactAuthKey);
            expect(String(dbSource.metadata.url)).toContain("_redacted=");
            expect(String(dbSource.metadata.externalUri)).not.toContain(
              secretQueryToken,
            );
            expect(String(dbSource.metadata.externalUri)).not.toContain(
              compactAuthKey,
            );
            expect(String(dbSource.metadata.externalUri)).toContain(
              "_redacted=",
            );

            const storedDoc =
              await b.runtime.kbService.storageManager.readSourceDocument(
                secretKbId,
                dbSource.id,
                typeof dbSource.metadata.sourceDocObjectKey === "string"
                  ? dbSource.metadata.sourceDocObjectKey
                  : undefined,
              );
            expect(JSON.stringify(storedDoc)).not.toContain(secretQueryToken);
            expect(JSON.stringify(storedDoc)).not.toContain(compactAuthKey);
          }
          expect(
            dbSources.some((s) => String(s.uri).includes("tab=overview")),
          ).toBe(true);
          expect(
            dbSources.some((s) => String(s.uri).includes("tab=compact")),
          ).toBe(true);

          const apiSourcesRes = await bApi.get(kb(secretKbId, "/sources"));
          expect(JSON.stringify(apiSourcesRes)).not.toContain(secretQueryToken);
          expect(JSON.stringify(apiSourcesRes)).not.toContain(compactAuthKey);
          const apiSources = recs(apiSourcesRes.sources);
          expect(apiSources).toHaveLength(2);
          for (const apiSource of apiSources) {
            expect(String(apiSource.uri)).toContain("_redacted=");
            expect(String(asRecord(apiSource.metadata).url)).toContain(
              "_redacted=",
            );
            expect(String(asRecord(apiSource.metadata).externalUri)).toContain(
              "_redacted=",
            );
          }

          const secretRun2 = asRecord(
            (await bApi.post(`${secretConnPath}/run`, {})).syncRun,
          );
          expect(secretRun2.status).toBe("success");
          expect(secretRun2.itemsAdded).toBe(0);
          expect(secretRun2.itemsUpdated).toBe(0);
          expect(secretRun2.itemsDeleted).toBe(0);
          expect(secretRun2.itemsSkipped).toBe(2);
        } finally {
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
          site.stop(true);
          disallowedUp.stop(true);
        }
      },
    );

    test(
      "Wave 4 web-crawl provisioning: async REST provision, dedup across seed order & maxPages, CLI --wait completion & partial exit code 1",
      { timeout: 60_000 },
      async () => {
        let releaseGate!: () => void;
        const crawlGate = new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
        let gateArmed = true;
        let markDrainReached!: () => void;
        const drainReached = new Promise<void>((resolve) => {
          markDrainReached = resolve;
        });
        let releaseDrainGate!: () => void;
        const drainGate = new Promise<void>((resolve) => {
          releaseDrainGate = resolve;
        });

        const site = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const p = new URL(req.url).pathname;
            const html = (title: string, body: string) =>
              new Response(
                `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`,
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            if (p === "/guide/index.html") {
              if (gateArmed) {
                gateArmed = false;
                await Promise.race([crawlGate, Bun.sleep(5_000)]);
              }
              return html(
                "Platform Integration Guide",
                '<h1>Platform Integration Guide</h1><h2>Authentication Flow</h2><p>Clients authenticate with workspace HMAC-SHA256 tokens before invoking sync or search routes.</p><a href="/guide/billing.html">Billing</a><a href="/guide/webhooks.html">Webhooks</a>',
              );
            }
            if (p === "/guide/billing.html") {
              return html(
                "Settlement Clearing Rules",
                '<h1>Settlement Clearing Rules</h1><h2>Batch Window</h2><p>Cross-border clearing batches settle every T+1 business day with idempotent ledger reconciliation.</p><a href="/guide/index.html">Back</a>',
              );
            }
            if (p === "/guide/webhooks.html") {
              return html(
                "Signed Webhooks",
                "<h1>Signed Webhooks</h1><h2>Signature Verification</h2><p>Webhook deliveries sign raw payloads using HMAC-SHA256 with constant-time validation.</p>",
              );
            }
            if (p === "/cli-ok/index.html") {
              return html(
                "CLI Crawl Home",
                '<h1>CLI Crawl Home</h1><h2>Overview</h2><p>CLI provisioned documentation entry point with deterministic crawl scope.</p><a href="/cli-ok/runbook.html">Runbook</a>',
              );
            }
            if (p === "/cli-ok/runbook.html") {
              return html(
                "CLI Crawl Runbook",
                "<h1>CLI Crawl Runbook</h1><h2>Recovery Steps</h2><p>Operators inspect sync run logs and compile job progress through okfkb CLI.</p>",
              );
            }
            if (p === "/cli-partial/index.html") {
              return html(
                "CLI Partial Root",
                '<h1>CLI Partial Root</h1><h2>Index</h2><p>Links to child pages exceeding a one-page crawl budget.</p><a href="/cli-partial/child.html">Child</a>',
              );
            }
            if (p === "/cli-partial/child.html") {
              return html(
                "CLI Partial Child",
                "<h1>CLI Partial Child</h1><p>Unvisited when maxPages is one.</p>",
              );
            }
            if (p === "/stop-drain/index.html") {
              markDrainReached();
              await Promise.race([drainGate, Bun.sleep(5_000)]);
              return html(
                "Stop Drain Page",
                "<h1>Stop Drain Page</h1><p>Completed before SyncService.stop resolved.</p>",
              );
            }
            return new Response("Not Found", { status: 404 });
          },
        });

        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";

        try {
          const b = await harness.boot("okfkb-e2e-w4-webcrawl-prov-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "all",
            DEV_API_KEY: DEV_KEY,
            WORKER_POLL_MS: "100",
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const origin = `http://127.0.0.1:${site.port}`;
          const seedA = `${origin}/guide/index.html`;
          const seedB = `${origin}/guide/billing.html`;
          const isTerminal = (st: unknown) =>
            st === "completed" || st === "partial" || st === "failed";
          const waitOp = async (opId: string) => {
            let op: Rec = {};
            for (const end = Date.now() + 30_000; Date.now() < end;) {
              op = asRecord(
                (
                  await bApi.get(
                    `${WS}/sync/operations/${encodeURIComponent(opId)}`,
                  )
                ).operation,
              );
              if (isTerminal(op.status)) return op;
              await Bun.sleep(100);
            }
            return op;
          };

          const prov1 = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "web-crawl",
              name: "Async Web Crawl KB",
              language: "en",
              autoCompile: true,
              autoGenerateScenarios: true,
              config: {
                seedUrls: [seedB, seedA],
                allowedPathPrefixes: ["/guide"],
                maxDepth: 1,
                maxPages: 10,
              },
            },
            202,
          );
          expect(prov1.deduplicated).toBe(false);
          expect(prov1.syncRun).toBeNull();
          expect(prov1.compileJob).toBeNull();
          const op1 = asRecord(prov1.operation);
          expect(["queued", "syncing"]).toContain(String(op1.status));

          const prov2 = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "web-crawl",
              autoCompile: true,
              autoGenerateScenarios: true,
              config: {
                seedUrls: [seedA, seedB],
                allowedPathPrefixes: ["/guide"],
                maxDepth: 1,
                maxPages: 25,
              },
            },
            200,
          );
          expect(prov2.deduplicated).toBe(true);
          expect(asRecord(prov2.operation).id).toBe(op1.id);
          expect(asRecord(prov2.kb).id).toBe(asRecord(prov1.kb).id);
          expect(asRecord(prov2.connection).id).toBe(
            asRecord(prov1.connection).id,
          );

          releaseGate();
          const doneOp1 = await waitOp(String(op1.id));
          expect(doneOp1.status).toBe("completed");
          expect(asRecord(asRecord(doneOp1.stages).sync).status).toBe(
            "completed",
          );
          expect(asRecord(asRecord(doneOp1.stages).compile).status).toBe(
            "completed",
          );
          expect(asRecord(asRecord(doneOp1.stages).scenarios).status).toBe(
            "completed",
          );
          expect(Number(doneOp1.generatedScenarioCount)).toBeGreaterThanOrEqual(
            1,
          );

          const provKbId = String(asRecord(prov1.kb).id);
          const compiledPages = recs(
            (await bApi.get(kb(provKbId, "/pages"))).pages,
          );
          expect(compiledPages.length).toBeGreaterThanOrEqual(2);
          const scenarios = recs(
            (await bApi.get(kb(provKbId, "/scenarios"))).items,
          );
          expect(scenarios.length).toBeGreaterThanOrEqual(1);

          const prov3 = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "web-crawl",
              autoCompile: true,
              autoGenerateScenarios: false,
              config: {
                seedUrls: [seedA, seedB],
                allowedPathPrefixes: ["/guide"],
                maxDepth: 1,
                maxPages: 15,
              },
            },
            202,
          );
          expect(prov3.deduplicated).toBe(false);
          expect(asRecord(prov3.kb).id).toBe(provKbId);
          expect(asRecord(prov3.connection).id).toBe(
            asRecord(prov1.connection).id,
          );
          expect(asRecord(prov3.operation).reusedKb).toBe(true);
          expect(asRecord(prov3.operation).reusedConnection).toBe(true);
          expect(
            asRecord(asRecord(prov3.connection).configSummary).maxPages,
          ).toBe(15);
          expect(
            (await waitOp(String(asRecord(prov3.operation).id))).status,
          ).toBe("completed");

          const cliEnv = cleanEnv({
            OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-w4-cli-cfg-"),
            OKFKB_SERVER_URL: b.baseUrl,
            OKFKB_API_KEY: DEV_KEY,
            NO_COLOR: "1",
          });
          const cliOkRes = await runCliAsync(
            [
              "sync",
              "provision",
              "web-crawl",
              "--workspace",
              "ws-default",
              "--name",
              "CLI Web Crawl Complete",
              "--seed-url",
              `${origin}/cli-ok/index.html`,
              "--path-prefix",
              "/cli-ok",
              "--max-depth",
              "1",
              "--max-pages",
              "10",
              "--wait",
              "--interval",
              "150",
              "--json",
            ],
            rootTmpDir,
            cliEnv,
          );
          expect(cliOkRes.exitCode).toBe(0);
          const cliOkJson = JSON.parse(cliOkRes.stdout) as Rec;
          expect(asRecord(cliOkJson.operation).status).toBe("completed");
          expect(asRecord(cliOkJson.connection).type).toBe("web-crawl");
          expect(
            asRecord(asRecord(cliOkJson.connection).configSummary).maxPages,
          ).toBe(10);

          const cliPartialRes = await runCliAsync(
            [
              "sync",
              "provision",
              "web-crawl",
              "--workspace",
              "ws-default",
              "--name",
              "CLI Web Crawl Partial",
              "--seed-url",
              `${origin}/cli-partial/index.html`,
              "--path-prefix",
              "/cli-partial",
              "--max-depth",
              "1",
              "--max-pages",
              "1",
              "--wait",
              "--interval",
              "150",
              "--json",
            ],
            rootTmpDir,
            cliEnv,
          );
          expect(cliPartialRes.exitCode).toBe(1);
          const cliPartialJson = JSON.parse(cliPartialRes.stdout) as Rec;
          expect(asRecord(cliPartialJson.operation).status).toBe("partial");

          const drainProv = await bApi.post(
            `${WS}/sync/provision`,
            {
              type: "web-crawl",
              name: "SyncService Stop Drain KB",
              language: "en",
              autoCompile: false,
              autoGenerateScenarios: false,
              config: {
                seedUrls: [`${origin}/stop-drain/index.html`],
                allowedPathPrefixes: ["/stop-drain"],
                maxDepth: 0,
                maxPages: 5,
              },
            },
            202,
          );
          const drainOpId = String(asRecord(drainProv.operation).id);
          const drainKbId = String(asRecord(drainProv.kb).id);
          await drainReached;

          let stopResolved = false;
          const stopPromise = b.runtime.syncService.stop(5_000).then(() => {
            stopResolved = true;
          });
          await Bun.sleep(100);
          expect(stopResolved).toBe(false);
          releaseDrainGate();
          await stopPromise;
          expect(stopResolved).toBe(true);

          const drainOpAfterStop = asRecord(
            (
              await bApi.get(
                `${WS}/sync/operations/${encodeURIComponent(drainOpId)}`,
              )
            ).operation,
          );
          expect(drainOpAfterStop.status).toBe("completed");
          expect(asRecord(asRecord(drainOpAfterStop.stages).sync).status).toBe(
            "completed",
          );
          const drainSources = recs(
            (await bApi.get(kb(drainKbId, "/sources"))).sources,
          );
          expect(drainSources).toHaveLength(1);
        } finally {
          releaseGate();
          releaseDrainGate();
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
          site.stop(true);
        }
      },
    );

    test(
      "Wave 4 sync security & RBAC: credential destination binding, Feishu mode switch, and viewer sync status visibility",
      { timeout: 45_000 },
      async () => {
        const feishuAuthBodies: Rec[] = [];
        const feishuAuthHeaders: string[] = [];

        const upA = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/payments-docs") {
              return Response.json({
                id: 42,
                name: "payments-docs",
                full_name: "acme/payments-docs",
                default_branch: "main",
              });
            }
            if (p === "/api/v4/projects/9001") {
              return Response.json({
                id: 9001,
                name: "risk-engine",
                path_with_namespace: "core/risk-engine",
                default_branch: "main",
              });
            }
            if (p === "/open-apis/auth/v3/tenant_access_token/internal") {
              const authBody = asRecord(await req.json());
              feishuAuthBodies.push(authBody);
              if (authBody.app_id === "cli_leak_test") {
                return Response.json({
                  code: 0,
                  tenant_access_token: "t-secret-exchanged-token",
                  expire: 7200,
                });
              }
              return Response.json({
                code: 0,
                tenant_access_token: "t-exchanged-feishu-token",
                expire: 7200,
              });
            }
            if (p === "/open-apis/wiki/v2/spaces/spc_leak_http/nodes") {
              return new Response(
                "Upstream auth error: Authorization Bearer t-secret-exchanged-token (raw=t-secret-exchanged-token)",
                { status: 401 },
              );
            }
            if (p === "/open-apis/wiki/v2/spaces/spc_leak_api/nodes") {
              return Response.json({
                code: 99991663,
                msg: "Invalid tenant token Bearer t-secret-exchanged-token",
              });
            }
            if (p === "/open-apis/wiki/v2/spaces/spc_ops_01/nodes") {
              feishuAuthHeaders.push(req.headers.get("authorization") ?? "");
              return Response.json({
                code: 0,
                data: { items: [], has_more: false },
              });
            }
            if (p === "/crawl/index.html") {
              return new Response(
                '<!doctype html><html><head><title>Partial Crawl</title></head><body><h1>Root</h1><a href="/crawl/next.html">Next</a></body></html>',
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            }
            if (p === "/crawl/next.html") {
              return new Response(
                "<!doctype html><html><head><title>Next</title></head><body><h1>Next</h1></body></html>",
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
              );
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        const upB = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch() {
            return Response.json({ ok: true });
          },
        });

        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";

        try {
          const b = await harness.boot("okfkb-e2e-w4-sync-sec-", {
            NODE_ENV: "test",
            AUTH_REQUIRED: "false",
            SERVER_ROLE: "api",
            DEV_API_KEY: DEV_KEY,
          });
          const bApi = createClient(b.baseUrl, { token: DEV_KEY });
          const originA = `http://127.0.0.1:${upA.port}`;
          const originB = `http://127.0.0.1:${upB.port}`;

          const secKbId = await bApi.createKb({
            name: "Sync Credential Binding KB",
            mode: "docs",
            language: "en",
          });

          const ghConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(secKbId, "/sync-connections"),
                  {
                    type: "github",
                    name: "Bound GitHub",
                    autoCompile: false,
                    config: {
                      baseUrl: originA,
                      owner: "acme",
                      repo: "payments-docs",
                      branch: "main",
                      token: "ghp_bound_origin_secret_001",
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const ghDenied = await bApi.patch(
            kb(secKbId, `/sync-connections/${ghConnId}`),
            { config: { baseUrl: originB } },
            400,
          );
          expect(String(asRecord(ghDenied.error).message)).toContain(
            "Explicit credentials",
          );
          const ghUpdated = asRecord(
            (
              await bApi.patch(kb(secKbId, `/sync-connections/${ghConnId}`), {
                config: {
                  baseUrl: originB,
                  token: "ghp_rebound_origin_secret_002",
                },
              })
            ).connection,
          );
          expect(asRecord(ghUpdated.configSummary).hasToken).toBe(true);

          const glConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(secKbId, "/sync-connections"),
                  {
                    type: "gitlab",
                    name: "Bound GitLab",
                    autoCompile: false,
                    config: {
                      baseUrl: originA,
                      projectId: "9001",
                      branch: "main",
                      token: "glpat_bound_origin_secret_001",
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const glDenied = await bApi.patch(
            kb(secKbId, `/sync-connections/${glConnId}`),
            { config: { baseUrl: originB } },
            400,
          );
          expect(String(asRecord(glDenied.error).message)).toContain(
            "Explicit credentials",
          );
          const glUpdated = asRecord(
            (
              await bApi.patch(kb(secKbId, `/sync-connections/${glConnId}`), {
                config: {
                  baseUrl: originB,
                  token: "glpat_rebound_origin_secret_002",
                },
              })
            ).connection,
          );
          expect(asRecord(glUpdated.configSummary).hasToken).toBe(true);

          const fsConn = asRecord(
            (
              await bApi.post(
                kb(secKbId, "/sync-connections"),
                {
                  type: "feishu",
                  name: "Bound Feishu",
                  autoCompile: false,
                  config: {
                    baseUrl: originA,
                    spaceId: "spc_ops_01",
                    accessToken: "t-old-static-feishu-token",
                  },
                },
                201,
              )
            ).connection,
          );
          const fsConnId = String(fsConn.id);
          const fsPath = kb(secKbId, `/sync-connections/${fsConnId}`);
          expect(asRecord(fsConn.configSummary).hasToken).toBe(true);
          expect(asRecord(fsConn.configSummary).hasAppSecret).toBe(false);

          const fsTestBefore = await bApi.post(`${fsPath}/test`, {});
          expect(fsTestBefore.ok).toBe(true);
          expect(feishuAuthHeaders.at(-1)).toBe(
            "Bearer t-old-static-feishu-token",
          );

          await bApi.patch(fsPath, { config: { baseUrl: originB } }, 400);
          await bApi.patch(
            fsPath,
            { config: { appId: "cli_only_appid" } },
            400,
          );

          const fsSwitched = asRecord(
            (
              await bApi.patch(fsPath, {
                config: {
                  appId: "cli_switched_app",
                  appSecret: "sec_switched_feishu_secret",
                },
              })
            ).connection,
          );
          expect(asRecord(fsSwitched.configSummary).hasAppSecret).toBe(true);
          expect(asRecord(fsSwitched.configSummary).hasToken).toBe(false);
          expect(asRecord(fsSwitched.configSummary).appId).toBe(
            "cli_switched_app",
          );

          const fsTestAfter = await bApi.post(`${fsPath}/test`, {});
          expect(fsTestAfter.ok).toBe(true);
          expect(feishuAuthBodies.at(-1)).toEqual({
            app_id: "cli_switched_app",
            app_secret: "sec_switched_feishu_secret",
          });
          expect(feishuAuthHeaders.at(-1)).toBe(
            "Bearer t-exchanged-feishu-token",
          );
          await bApi.patch(
            fsPath,
            { config: { appId: "cli_another_app" } },
            400,
          );

          const exchangedToken = "t-secret-exchanged-token";
          const leakAppSecret = "sec_feishu_leak_secret_99";
          for (const leakSpace of ["spc_leak_http", "spc_leak_api"]) {
            const adHocLeakTest = await bApi.post(
              kb(secKbId, "/sync-connections/test"),
              {
                type: "feishu",
                config: {
                  baseUrl: originA,
                  spaceId: leakSpace,
                  appId: "cli_leak_test",
                  appSecret: leakAppSecret,
                },
              },
            );
            expect(adHocLeakTest.ok).toBe(false);
            expect(JSON.stringify(adHocLeakTest)).not.toContain(exchangedToken);
            expect(JSON.stringify(adHocLeakTest)).not.toContain(leakAppSecret);
            expect(String(adHocLeakTest.message)).toContain("[REDACTED]");

            const leakConnId = String(
              asRecord(
                (
                  await bApi.post(
                    kb(secKbId, "/sync-connections"),
                    {
                      type: "feishu",
                      name: `Feishu Leak Check ${leakSpace}`,
                      autoCompile: false,
                      config: {
                        baseUrl: originA,
                        spaceId: leakSpace,
                        appId: "cli_leak_test",
                        appSecret: leakAppSecret,
                      },
                    },
                    201,
                  )
                ).connection,
              ).id,
            );
            const leakRunRes = await bApi.req(
              kb(secKbId, `/sync-connections/${leakConnId}/run`),
              { method: "POST", body: {} },
            );
            expect(leakRunRes.status).toBeGreaterThanOrEqual(400);
            expect(leakRunRes.text).not.toContain(exchangedToken);
            expect(leakRunRes.text).not.toContain(leakAppSecret);

            const directRunErr = await b.runtime.syncService
              .runSync(
                workspaceSystemPrincipal("ws-default", "e2e-feishu-redaction"),
                secKbId,
                leakConnId,
              )
              .then(
                () => null,
                (err: unknown) => err,
              );
            expect(directRunErr instanceof Error).toBe(true);
            expect(String(directRunErr)).not.toContain(exchangedToken);
            expect(String(directRunErr)).not.toContain(leakAppSecret);
            expect(String(directRunErr)).toContain("[REDACTED]");

            const leakLogs = recs(
              (
                await bApi.get(
                  kb(secKbId, `/sync-connections/${leakConnId}/logs`),
                )
              ).logs,
            );
            expect(leakLogs[0]?.status).toBe("failed");
            expect(String(leakLogs[0]?.errorMessage)).not.toContain(
              exchangedToken,
            );
            expect(String(leakLogs[0]?.errorMessage)).not.toContain(
              leakAppSecret,
            );
            expect(String(leakLogs[0]?.errorMessage)).toContain("[REDACTED]");

            const leakConnAfter = recs(
              (await bApi.get(kb(secKbId, "/sync-connections"))).connections,
            ).find((c) => c.id === leakConnId);
            expect(String(leakConnAfter?.errorMessage)).not.toContain(
              exchangedToken,
            );
            expect(String(leakConnAfter?.errorMessage)).not.toContain(
              leakAppSecret,
            );
            expect(String(leakConnAfter?.errorMessage)).toContain("[REDACTED]");
          }

          const visKbId = await bApi.createKb({
            name: "Viewer Sync Visibility KB",
            mode: "docs",
            language: "en",
          });
          await bApi.putPage(
            visKbId,
            "guides/policy.md",
            "---\ntype: concept\ntitle: Policy\nstatus: stable\n---\n\n# Policy\n\nInitial policy document.\n",
          );
          await bApi.post(
            kb(visKbId, "/proposals"),
            {
              path: "guides/policy.md",
              markdown:
                "---\ntype: concept\ntitle: Policy\nstatus: stable\n---\n\n# Policy\n\nProposed update.\n",
              summary: "Viewer gating proposal",
            },
            201,
          );
          await bApi.post(
            kb(visKbId, "/requests"),
            { question: "How should viewer counts be gated?" },
            201,
          );

          const failConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(visKbId, "/sync-connections"),
                  {
                    type: "gitlab",
                    name: "Failing Connection",
                    autoCompile: false,
                    config: {
                      baseUrl: originA,
                      projectId: "missing-404",
                      branch: "main",
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          expect(
            (
              await bApi.req(
                kb(visKbId, `/sync-connections/${failConnId}/run`),
                { method: "POST", body: {} },
              )
            ).status,
          ).toBeGreaterThanOrEqual(400);

          const partConnId = String(
            asRecord(
              (
                await bApi.post(
                  kb(visKbId, "/sync-connections"),
                  {
                    type: "web-crawl",
                    name: "Partial Connection",
                    autoCompile: false,
                    config: {
                      seedUrls: [`${originA}/crawl/index.html`],
                      allowedPathPrefixes: ["/crawl"],
                      maxDepth: 1,
                      maxPages: 1,
                    },
                  },
                  201,
                )
              ).connection,
            ).id,
          );
          const partRun = asRecord(
            (
              await bApi.post(
                kb(visKbId, `/sync-connections/${partConnId}/run`),
                {},
              )
            ).syncRun,
          );
          expect(partRun.status).toBe("partial");

          const viewerKey = (
            await bApi.createKey({
              name: "Wave 4 Viewer Key",
              role: "viewer",
            })
          ).secretKey;
          const viewerApi = createClient(b.baseUrl, { token: viewerKey });

          const ownerOvStats = asRecord(
            recs((await bApi.get(`${WS}/overview`)).kbs).find(
              (k) => k.id === visKbId,
            )?.stats,
          );
          expect(ownerOvStats.failedConnectionCount).toBe(1);
          expect(ownerOvStats.partialConnectionCount).toBe(1);
          expect(ownerOvStats.openProposalCount).toBe(1);
          expect(ownerOvStats.openRequestCount).toBe(1);

          const viewerOvStats = asRecord(
            recs((await viewerApi.get(`${WS}/overview`)).kbs).find(
              (k) => k.id === visKbId,
            )?.stats,
          );
          expect(viewerOvStats.failedConnectionCount).toBe(1);
          expect(viewerOvStats.partialConnectionCount).toBe(1);
          expect(viewerOvStats.openProposalCount).toBeUndefined();
          expect(viewerOvStats.openRequestCount).toBeUndefined();
          expect(viewerOvStats.openFeedbackCount).toBeUndefined();

          const ownerActivity = await bApi.get(kb(visKbId, "/activity"));
          expect(ownerActivity.openProposalCount).toBe(1);
          expect(ownerActivity.openRequestCount).toBe(1);

          const viewerActivity = await viewerApi.get(kb(visKbId, "/activity"));
          expect(viewerActivity.openProposalCount).toBe(0);
          expect(viewerActivity.openRequestCount).toBe(0);
          expect(viewerActivity.openFeedbackCount).toBe(0);
        } finally {
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
          upA.stop(true);
          upB.stop(true);
        }
      },
    );

    test("Wave O2 oRPC wire compatibility: strict paths, HEAD, JSON/validation errors, optional bodies, query params, and idempotency replay", async () => {
      const authHeaders = { Authorization: `Bearer ${DEV_KEY}` };
      const rawFetch = async (
        method: string,
        pathname: string,
        rawBody?: string,
        extraHeaders: Record<string, string> = {},
      ) => {
        const res = await fetch(`${baseUrl}${pathname}`, {
          method,
          headers: { ...authHeaders, ...extraHeaders },
          ...(rawBody !== undefined ? { body: rawBody } : {}),
        });
        const text = await res.text();
        return {
          status: res.status,
          headers: res.headers,
          text,
          json: text.trim().startsWith("{") ? (JSON.parse(text) as Rec) : null,
        };
      };

      const trailingSlash = await api.go("GET", "/api/v1/workspaces/", 404);
      expect(asRecord(trailingSlash.json?.error).code).toBe("not_found");

      const encodedMissing = await api.go(
        "GET",
        "/api/v1/workspaces/missing%2Fws",
        404,
      );
      const encodedMissingErr = asRecord(encodedMissing.json?.error);
      expect(encodedMissingErr.code).toBe("not_found");
      expect(String(encodedMissingErr.message)).toContain("missing/ws");
      expect(
        String(encodedMissingErr.message).startsWith("Route not found:"),
      ).toBe(false);

      const doubleEncodedMissing = await api.go(
        "GET",
        "/api/v1/workspaces/missing%252Fws",
        404,
      );
      const doubleEncodedErr = asRecord(doubleEncodedMissing.json?.error);
      expect(doubleEncodedErr.code).toBe("not_found");
      expect(String(doubleEncodedErr.message)).toContain("missing%2Fws");
      expect(
        String(doubleEncodedErr.message).startsWith("Route not found:"),
      ).toBe(false);

      const unencodedMultiSegment = await api.go(
        "GET",
        "/api/v1/workspaces/missing/ws",
        404,
      );
      const unencodedErr = asRecord(unencodedMultiSegment.json?.error);
      expect(unencodedErr.code).toBe("not_found");
      expect(String(unencodedErr.message).startsWith("Route not found:")).toBe(
        true,
      );

      const badPageSize = await api.go(
        "GET",
        "/api/v1/workspaces?pageSize=101",
        400,
      );
      expect(asRecord(badPageSize.json?.error).code).toBe("bad_request");

      const badAuditRole = await api.go(
        "GET",
        `${WS}/audit-logs?role=invalid`,
        400,
      );
      const badAuditErr = asRecord(badAuditRole.json?.error);
      expect(badAuditErr.code).toBe("bad_request");
      expect(badAuditErr.message).toBe("Invalid audit role or authType.");

      const badSessionBody = await api.go("POST", `${WS}/chat/sessions`, 400, {
        kbIds: [2],
      });
      const badSessionErr = asRecord(badSessionBody.json?.error);
      expect(badSessionErr.code).toBe("validation_error");
      const badSessionIssues = recs(asRecord(badSessionErr.details).issues);
      expect(badSessionIssues[0]?.path).toBe("kbIds.0");
      expect(badSessionIssues[0]?.code).toBe("invalid_type");

      const headRes = await rawFetch("HEAD", "/api/v1/workspaces");
      expect(headRes.status).toBe(200);
      expect(headRes.text).toBe("");

      for (const badBody of ["{bad", ""]) {
        const badJson = await rawFetch("POST", "/api/v1/workspaces", badBody, {
          "Content-Type": "application/json",
        });
        expect(badJson.status).toBe(400);
        const badErr = asRecord(badJson.json?.error);
        expect(badErr.code).toBe("bad_request");
        expect(badErr.message).toBe("Request body must be valid JSON.");
      }

      const reqId = "e2e-o2-validation-001";
      const valRes = await api.go(
        "POST",
        "/api/v1/workspaces",
        400,
        { name: "" },
        { headers: { "X-Request-Id": reqId } },
      );
      expect(valRes.headers.get("x-request-id")).toBe(reqId);
      expect(valRes.headers.get("x-api-version")).toBe("v1");
      expect(valRes.headers.get("x-content-type-options")).toBe("nosniff");
      const valErr = asRecord(valRes.json?.error);
      expect(valErr.code).toBe("validation_error");
      expect(valErr.requestId).toBe(reqId);
      const valIssues = recs(asRecord(valErr.details).issues);
      expect(valIssues.some((issue) => issue.path === "name")).toBe(true);
      expect(
        valIssues.some((issue) => String(issue.path).startsWith("body.")),
      ).toBe(false);

      const createdSessionIds: string[] = [];
      const createdKbIds: string[] = [];
      const createdWorkspaceIds: string[] = [];
      try {
        const emptyIdemWs = await api.go(
          "POST",
          "/api/v1/workspaces",
          201,
          { name: `O2 Empty Idempotency WS ${Date.now()}` },
          { headers: { "Idempotency-Key": "" } },
        );
        const emptyIdemWsId = String(asRecord(emptyIdemWs.json?.workspace).id);
        expect(emptyIdemWsId.length).toBeGreaterThan(0);
        createdWorkspaceIds.push(emptyIdemWsId);

        for (const optBody of ["", "   ", "null"]) {
          const created = await rawFetch(
            "POST",
            `${WS}/chat/sessions`,
            optBody,
            { "Content-Type": "application/json" },
          );
          expect(created.status).toBe(201);
          const sessionId = String(asRecord(created.json?.session).id);
          expect(sessionId.length).toBeGreaterThan(0);
          createdSessionIds.push(sessionId);
        }

        const repeatedScalar = await api.get("/api/v1/workspaces?q=a&q=b", 200);
        expect(Array.isArray(repeatedScalar.workspaces)).toBe(true);

        const defaultWsName = String(
          asRecord((await api.get(WS, 200)).workspace).name,
        );
        const firstValueScalar = await api.get(
          `/api/v1/workspaces?q=${encodeURIComponent(defaultWsName)}&q=nonexistent-sentinel-o2`,
          200,
        );
        expect(
          recs(firstValueScalar.workspaces).some((w) => w.id === "ws-default"),
        ).toBe(true);

        const kbA = await api.createKb({
          name: "O2 Graph KB A",
          mode: "docs",
          language: "en",
        });
        createdKbIds.push(kbA);
        const kbB = await api.createKb({
          name: "O2 Graph KB B",
          mode: "docs",
          language: "en",
        });
        createdKbIds.push(kbB);
        const kbC = await api.createKb({
          name: "O2 Graph KB C",
          mode: "docs",
          language: "en",
        });
        createdKbIds.push(kbC);

        const emptyDraftBrowse = await api.go(
          "POST",
          kb(kbA, "/sync-connections/browse"),
          400,
          {},
        );
        const emptyDraftBrowseErr = asRecord(emptyDraftBrowse.json?.error);
        expect(emptyDraftBrowseErr.code).toBe("bad_request");
        expect(emptyDraftBrowseErr.message).toBe(
          "type and config are required to browse resources.",
        );

        const graphRes = await api.get(
          `${kb(kbA, "/business-graph")}?kbIds=${encodeURIComponent(kbA)},${encodeURIComponent(kbB)}&kbIds=${encodeURIComponent(kbC)}`,
          200,
        );
        const graphScopeKbIds = asArray(asRecord(graphRes.scope).kbIds).map(
          String,
        );
        expect(graphScopeKbIds).toContain(kbA);
        expect(graphScopeKbIds).toContain(kbB);
        expect(graphScopeKbIds).toContain(kbC);

        const idemKey = `e2e-o2-idem-400-${Date.now()}`;
        const idem1 = await api.go(
          "POST",
          "/api/v1/workspaces",
          400,
          { name: "" },
          { headers: { "Idempotency-Key": idemKey } },
        );
        expect(idem1.headers.get("idempotency-replayed")).toBeNull();
        expect(asRecord(idem1.json?.error).code).toBe("validation_error");

        const idem2 = await api.go(
          "POST",
          "/api/v1/workspaces",
          400,
          { name: "" },
          { headers: { "Idempotency-Key": idemKey } },
        );
        expect(idem2.headers.get("idempotency-replayed")).toBe("true");
        expect(asRecord(idem2.json?.error).code).toBe("validation_error");
      } finally {
        for (const sessionId of createdSessionIds) {
          await api.del(`/api/v1/chat/sessions/${sessionId}`, 200);
        }
        for (const tempKbId of createdKbIds) {
          await api.del(kb(tempKbId), 200);
        }
        for (const tempWsId of createdWorkspaceIds) {
          await api.del(`/api/v1/workspaces/${tempWsId}`, 200);
        }
      }
    });

    test("Wave O3 Auth & KB oRPC wire compatibility: pre-decode 403, conditional 304, If-Match 412, dynamic 200/201, query errors, and fallback parity", async () => {
      const rawFetch = async (
        method: string,
        pathname: string,
        rawBody?: string,
        headers: Record<string, string> = {},
      ) => {
        const res = await fetch(`${baseUrl}${pathname}`, {
          method,
          headers,
          ...(rawBody !== undefined ? { body: rawBody } : {}),
        });
        const text = await res.text();
        return {
          status: res.status,
          headers: res.headers,
          text,
          json: text.trim().startsWith("{") ? (JSON.parse(text) as Rec) : null,
        };
      };
      const devHeaders = { Authorization: `Bearer ${DEV_KEY}` };

      const pubStatus = await rawFetch("GET", "/api/v1/auth/status");
      expect(pubStatus.status).toBe(200);
      expect(typeof pubStatus.json?.authRequired).toBe("boolean");

      const patchMe = await rawFetch("PATCH", "/api/v1/users/me", "{bad", {
        ...devHeaders,
        "Content-Type": "application/json",
      });
      expect(patchMe.status).toBe(403);
      expect(asRecord(patchMe.json?.error).code).toBe("forbidden");

      const postPass = await rawFetch(
        "POST",
        "/api/v1/users/me/password",
        "{bad",
        {
          ...devHeaders,
          "Content-Type": "application/json",
        },
      );
      expect(postPass.status).toBe(403);
      expect(asRecord(postPass.json?.error).code).toBe("forbidden");

      const viewerKeyInfo = await api.createKey({
        name: `O3 PreDecode Viewer ${Date.now()}`,
        role: "viewer",
      });
      let tempKbId = "";
      try {
        const headAdminDenied = await rawFetch(
          "HEAD",
          "/api/v1/admin/users?pageSize=999",
          undefined,
          { Authorization: `Bearer ${viewerKeyInfo.secretKey}` },
        );
        expect(headAdminDenied.status).toBe(403);
        expect(headAdminDenied.text).toBe("");

        tempKbId = await api.createKb({
          name: `O3 Wire Compat KB ${Date.now()}`,
          mode: "docs",
          language: "en",
        });

        const pagePath = "concepts/o3-wire-page.md";
        const putRes = await api.go(
          "PUT",
          kb(tempKbId, "/pages/content"),
          200,
          {
            path: pagePath,
            markdown:
              "---\ntype: concept\ntitle: O3 Wire Page\nstatus: stable\n---\n\n# O3 Wire Page\n\nLegacy claim alpha.\n",
          },
        );
        const putEtag = putRes.headers.get("etag");
        expect(putEtag && putEtag.length > 0).toBe(true);

        const conflictPut = await api.go(
          "PUT",
          kb(tempKbId, "/pages/content"),
          412,
          {
            path: pagePath,
            markdown:
              "---\ntype: concept\ntitle: O3 Wire Page\nstatus: stable\n---\n\n# O3 Wire Page\n\nConflicting edit.\n",
          },
          { headers: { "If-Match": '"wrong-etag"' } },
        );
        const conflictErr = asRecord(conflictPut.json?.error);
        expect(conflictErr.code).toBe("version_conflict");
        expect(typeof conflictErr.currentVersionHash).toBe("string");
        expect(String(conflictErr.currentVersionHash).length).toBeGreaterThan(
          0,
        );

        const content200 = await rawFetch(
          "GET",
          `${kb(tempKbId, "/pages/content")}?path=${encodeURIComponent(pagePath)}`,
          undefined,
          devHeaders,
        );
        expect(content200.status).toBe(200);
        const contentEtag = content200.headers.get("etag");
        expect(contentEtag && contentEtag.length > 0).toBe(true);

        const content304 = await rawFetch(
          "GET",
          `${kb(tempKbId, "/pages/content")}?path=${encodeURIComponent(pagePath)}`,
          undefined,
          { ...devHeaders, "If-None-Match": contentEtag! },
        );
        expect(content304.status).toBe(304);
        expect(content304.text).toBe("");
        expect(content304.headers.get("etag")).toBe(contentEtag);

        const export200 = await rawFetch(
          "GET",
          kb(tempKbId, "/export/okf"),
          undefined,
          devHeaders,
        );
        expect(export200.status).toBe(200);
        const exportEtag = export200.headers.get("etag");
        expect(exportEtag && exportEtag.length > 0).toBe(true);

        const export304 = await rawFetch(
          "GET",
          kb(tempKbId, "/export/okf"),
          undefined,
          { ...devHeaders, "If-None-Match": exportEtag! },
        );
        expect(export304.status).toBe(304);
        expect(export304.text).toBe("");
        expect(export304.headers.get("etag")).toBe(exportEtag);

        const sweepDry = await api.go(
          "POST",
          kb(tempKbId, "/facts/sweep"),
          200,
          {
            targetPath: pagePath,
            staleClaim: "Legacy claim alpha.",
            newFact: "Updated claim beta.",
            applyAsProposals: false,
          },
        );
        expect(sweepDry.json?.applied).toBe(false);
        expect(asArray(sweepDry.json?.createdProposals)).toHaveLength(0);

        const missingContentPath = await api.go(
          "GET",
          kb(tempKbId, "/pages/content"),
          400,
        );
        const missingContentErr = asRecord(missingContentPath.json?.error);
        expect(missingContentErr.code).toBe("bad_request");
        expect(missingContentErr.message).toBe(
          "Query parameter 'path' is required.",
        );

        const missingDeletePath = await api.go(
          "DELETE",
          kb(tempKbId, "/pages/content"),
          400,
        );
        const missingDeleteErr = asRecord(missingDeletePath.json?.error);
        expect(missingDeleteErr.code).toBe("bad_request");
        expect(missingDeleteErr.message).toBe(
          "Query parameter 'path' is required.",
        );

        const missingDiffFrom = await api.go(
          "GET",
          `${kb(tempKbId, "/pages/diff")}?path=${encodeURIComponent(pagePath)}`,
          400,
        );
        const missingDiffErr = asRecord(missingDiffFrom.json?.error);
        expect(missingDiffErr.code).toBe("bad_request");
        expect(missingDiffErr.message).toBe(
          "Query parameters 'path' and 'from' are required.",
        );

        const claimsFallback = await api.get(
          `${kb(tempKbId, "/claims")}?view=other`,
          200,
        );
        expect(Array.isArray(claimsFallback.pages)).toBe(true);
        expect(Array.isArray(claimsFallback.issues)).toBe(true);

        const createdReq = asRecord(
          (
            await api.post(
              kb(tempKbId, "/requests"),
              { question: "Wave O3 scope fallback check?" },
              201,
            )
          ).request,
        );
        const reqFallback = await api.get(
          `${kb(tempKbId, `/requests/${String(createdReq.id)}`)}?scope=other`,
          200,
        );
        expect(asRecord(reqFallback.request).id).toBe(createdReq.id);

        const badReqCursor = await api.go(
          "GET",
          `${kb(tempKbId, "/requests")}?cursor=bad&status=invalid`,
          400,
        );
        expect(asRecord(badReqCursor.json?.error).code).toBe("bad_request");
        expect(asRecord(badReqCursor.json?.error).message).toBe(
          "Invalid pagination cursor.",
        );

        const badReqStatus = await api.go(
          "GET",
          `${kb(tempKbId, "/requests")}?status=invalid`,
          400,
        );
        const badReqStatusErr = asRecord(badReqStatus.json?.error);
        expect(badReqStatusErr.code).toBe("validation_error");
        const badReqStatusIssues = recs(
          asRecord(badReqStatusErr.details).issues,
        );
        expect(badReqStatusIssues[0]?.path).toBe("");
        expect(badReqStatusIssues[0]?.code).toBe("invalid_value");
      } finally {
        if (tempKbId) {
          await api.del(kb(tempKbId), 200);
        }
        await api.del(`${WS}/api-keys/${viewerKeyInfo.id}`, 200);
      }
    });
  },
);
