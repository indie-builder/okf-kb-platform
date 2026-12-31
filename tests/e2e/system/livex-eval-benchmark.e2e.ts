import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "e2e";
import type { ServerRuntime } from "../../../apps/server/src/app.js";
import * as S from "../../../packages/shared/dist/index.js";
import {
  type ApiClient,
  asArray,
  asRecord,
  cleanEnv,
  createClient,
  mdDoc,
  type Rec,
  recs,
  runCliAsync,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-livex-eval-benchmark-secret-0123456789abcdef";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const mkKb = (c: ApiClient, name: string, mode = "hybrid", language = "zh") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { commitMessage: `Seed ${p}` });
const gitHead = (dir: string) => {
  const r = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).toBe(0);
  return new TextDecoder().decode(r.stdout).trim();
};

describe(
  "LiveX Gate 4: 4-Level Routing Eval & 3-Arm Reproducible Benchmark Harness E2E",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let runtime!: ServerRuntime;
    let baseUrl = "";
    let wsId = "ws-default";
    let adminSecretKey = "";
    let owner!: ApiClient;
    let api!: ApiClient;
    let viewer!: ApiClient;
    let syncOnly!: ApiClient;
    let prevAllowLocalGit: string | undefined;
    let prevAllowPrivateNet: string | undefined;
    let crossKbSuiteId = "";

    beforeAll(async () => {
      prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
      prevAllowPrivateNet = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
      process.env.ALLOW_LOCAL_GIT_PATHS = "true";
      process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";
      const b = await harness.boot("okfkb-livex-gate4-", {
        API_KEY_SECRET: PROD_SECRET,
        SERVER_ROLE: "all",
        WORKER_POLL_MS: "100",
      });
      runtime = b.runtime;
      baseUrl = b.baseUrl;
      const setup = await b.setupOwner(
        "livex-g4@okf-livex.test",
        "LiveX Gate4 Owner",
        "LivexGate4Pass123!",
        "LiveX Benchmark Workspace",
        "10.0.14.1",
      );
      owner = setup.client;
      wsId = String(setup.workspace.id);
      const key = await owner.createKey({
        name: "LiveX Gate4 Admin Key",
        role: "admin",
        scopes: [
          "kb:read",
          "kb:write",
          "kb:compile",
          "sync:manage",
          "kb:admin",
        ],
      });
      adminSecretKey = key.secretKey;
      api = createClient(baseUrl, { token: key.secretKey });
      const viewerKey = await owner.createKey({
        name: "Wave2 Viewer Key",
        role: "viewer",
        scopes: ["kb:read"],
      });
      viewer = createClient(baseUrl, { token: viewerKey.secretKey });
      const syncOnlyKey = await owner.createKey({
        name: "Wave2 Sync-Only Key",
        role: "admin",
        scopes: ["kb:read", "sync:manage", "kb:compile"],
      });
      syncOnly = createClient(baseUrl, { token: syncOnlyKey.secretKey });
    });

    afterAll(async () => {
      if (prevAllowLocalGit === undefined)
        delete process.env.ALLOW_LOCAL_GIT_PATHS;
      else process.env.ALLOW_LOCAL_GIT_PATHS = prevAllowLocalGit;
      if (prevAllowPrivateNet === undefined)
        delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
      else process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivateNet;
      await harness.cleanup();
    });

    test(
      "4-level routing eval, 3-arm reproducible benchmark, divergence attribution, and selective rerun after KB update",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(owner, "LiveX Eval Benchmark KB");

        const repoDir = harness.initGitRepo(
          "okfkb-livex-bench-repo-",
          {
            "src/callback-handler.ts": [
              "export function handleRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              "    return acquireIdempotencyLock(refundNo);",
              "  }",
              "  return fallbackLegacyRefund(refundNo);",
              "}",
              "export function acquireIdempotencyLock(refundNo: string) {",
              "  return `lock:${refundNo}`;",
              "}",
              "export function fallbackLegacyRefund(refundNo: string) {",
              "  return `legacy:${refundNo}`;",
              "}",
              "",
            ].join("\n"),
            "config/prod-east.json": JSON.stringify(
              {
                environments: ["prod-east"],
                gray_refund_v2: {
                  enabled: true,
                  environments: ["prod-east"],
                },
              },
              null,
              2,
            ),
          },
          "Seed benchmark repo",
        );
        const repoSha = gitHead(repoDir);
        const gitSrc = asRecord(
          (
            await owner.post(
              kb(kbId, "/sources"),
              { type: "git", name: "refund-service", uri: repoDir },
              201,
            )
          ).source,
        );
        const repoUri = String(gitSrc.uri ?? repoDir);

        const callbackDoc = "docs/refund-callback-impl.md";
        await seed(
          owner,
          kbId,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调服务实现\nstatus: stable\nsources:\n  - resource: repo://src/callback-handler.ts\n---\n\n# 退款回调服务实现\n\n## 实现入口\n\nhandleRefundCallback 负责渠道退款回调接入与锁获取。\n`,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: callbackDoc,
        });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "支付退款",
                owner: "支付交易组",
                body: "## 边界\n\nDOMAIN-BOUNDARY-SAFE: 支付退款域严禁跳过回调幂等校验直接修改财务账目。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const refundScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "渠道退款回调处理",
                domain: domainPath,
                owner: "支付交易组",
                aliases: ["退款回调幂等", "refund-callback"],
                body: [
                  "SCENARIO-ONLY-IDEMPOTENCY-LOCK: 重复回调必须返回 HTTP 200 且严禁二次扣减可退余额。",
                  "",
                  "## 回调处理规则",
                  "",
                  "在 prod-east 灰度开启 gray_refund_v2 后进入 callback-sync 主链路。",
                ].join("\n"),
                steps: [
                  {
                    action: "核对退款回调服务实现",
                    page: callbackDoc,
                    kind: "api",
                    symbol: "handleRefundCallback",
                    chainId: "callback-sync",
                  },
                ],
                chains: [
                  {
                    id: "callback-sync",
                    name: "同步回调主链",
                    entry: "handleRefundCallback",
                    kind: "sync",
                    controlIds: ["ctrl-gray-v2"],
                    steps: [
                      {
                        action: "核对退款回调服务实现",
                        page: callbackDoc,
                        kind: "api",
                        symbol: "handleRefundCallback",
                        chainId: "callback-sync",
                      },
                    ],
                  },
                  {
                    id: "active-query",
                    name: "超时查单兜底",
                    entry: "fallbackLegacyRefund",
                    kind: "fallback",
                    condition: "回调超时 15 分钟未送达",
                    steps: [
                      {
                        action: "核对降级处理",
                        page: callbackDoc,
                        kind: "exception",
                        symbol: "fallbackLegacyRefund",
                        chainId: "active-query",
                      },
                    ],
                  },
                ],
                controls: [
                  {
                    id: "ctrl-gray-v2",
                    kind: "gray_release",
                    key: "gray_refund_v2",
                    environments: ["prod-east"],
                    condition: "prod-east 灰度开启 V2 回调幂等锁",
                    resource: "repo://config/prod-east.json",
                    defaultValue: "true",
                  },
                ],
                repoBaselines: [
                  {
                    repository: repoUri,
                    sourceId: String(gitSrc.id),
                    commitSha: repoSha,
                    environment: "prod-east",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: refundScenePath,
          publish: true,
        });

        const evalRun = S.EvaluationRunSchema.parse(
          await api.post(kb(kbId, "/scenarios/evaluate"), {
            name: "LiveX 4-level routing eval",
            save: true,
            cases: [
              {
                query: "调整退款回调幂等处理 handleRefundCallback",
                expected: [refundScenePath],
                expectedDomains: [domainPath],
                expectedRepos: [repoUri],
                expectedChains: ["callback-sync"],
                requiredPages: [callbackDoc],
                requiredFacts: [
                  "SCENARIO-ONLY-IDEMPOTENCY-LOCK",
                  "DOMAIN-BOUNDARY-SAFE",
                ],
              },
            ],
          }),
        );
        expect(evalRun.scores.passed).toBe(1);
        const levels = evalRun.scores.levels;
        expect(levels).toBeDefined();
        for (const lv of [
          levels!.domain,
          levels!.scenario,
          levels!.repo,
          levels!.coreChain,
        ]) {
          expect(lv.precision).toBe(1);
          expect(lv.recall).toBe(1);
          expect(lv.f1).toBe(1);
        }
        expect(evalRun.cases[0]?.levelPass).toEqual({
          domain: true,
          scenario: true,
          repo: true,
          coreChain: true,
        });

        const fxSceneExpected = "wiki/synthesis/支付退款/跨境换汇退款.md";
        const fxFact = "CROSS-BORDER-FX-LOCK: 跨境退款汇率锁定窗口为 30 分钟";

        const run1 = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "LiveX 3-Arm Baseline",
            datasetVersion: "ds-livex-2026.1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["no-kb", "rag", "scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
            tasks: [
              {
                id: "task-scenario-rule",
                title: "渠道退款回调幂等保护修改",
                query: "退款回调幂等 handleRefundCallback",
                chain: "callback-sync",
                environment: "prod-east",
                expectedDomains: [domainPath],
                expectedScenarios: [refundScenePath],
                expectedRepos: [repoUri],
                expectedChains: ["callback-sync"],
                requiredPages: [callbackDoc],
                requiredFacts: [
                  "SCENARIO-ONLY-IDEMPOTENCY-LOCK",
                  "DOMAIN-BOUNDARY-SAFE",
                ],
                requiredControls: ["gray_refund_v2"],
                requiredEvidenceResources: ["repo://src/callback-handler.ts"],
                compatibilityConstraints: ["严禁二次扣减可退余额"],
              },
              {
                id: "task-uncovered-missing-kb",
                title: "跨境换汇退款汇率锁定",
                query: "跨境换汇退款汇率锁定窗口",
                expectedDomains: [domainPath],
                expectedScenarios: [fxSceneExpected],
                requiredFacts: [fxFact],
              },
              {
                id: "task-misrouted",
                title: "难以路由的隐式退款工单",
                query: "qx99-unrelated-opaque-ticket-alpha",
                expectedScenarios: [refundScenePath],
                requiredFacts: ["SCENARIO-ONLY-IDEMPOTENCY-LOCK"],
              },
            ],
          }),
        );

        expect(run1.executionMode).toBe("deterministic-sim");
        expect(run1.datasetVersion).toBe("ds-livex-2026.1");
        expect(run1.sutVersion).toBe("sut-1.0.0");
        expect(run1.evaluatorVersion).toBe("eval-1.0.0");
        expect(run1.totalTasks).toBe(3);

        const t1 = run1.tasks.find((t) => t.taskId === "task-scenario-rule")!;
        const t1NoKb = t1.arms.find((a) => a.arm === "no-kb")!;
        const t1Rag = t1.arms.find((a) => a.arm === "rag")!;
        const t1Scene = t1.arms.find((a) => a.arm === "scenario-kb")!;

        expect(t1Scene.passed).toBe(true);
        expect(t1NoKb.passed).toBe(false);
        expect(t1Rag.passed).toBe(false);
        expect(t1Scene.dimensions.overall).toBeGreaterThan(
          t1Rag.dimensions.overall,
        );
        expect(t1Scene.dimensions.overall).toBeGreaterThan(
          t1NoKb.dimensions.overall,
        );
        expect(run1.scenarioVsNoKbDelta ?? 0).toBeGreaterThan(0);
        expect(run1.scenarioVsRagDelta ?? 0).toBeGreaterThan(0);

        for (const armRes of [t1NoKb, t1Rag, t1Scene]) {
          expect(armRes.trace.map((e) => e.stage)).toEqual([
            "understand",
            "route",
            "retrieve",
            "verify",
            "plan",
            "code",
            "test",
          ]);
        }

        const t2Scene = run1.tasks
          .find((t) => t.taskId === "task-uncovered-missing-kb")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(t2Scene.passed).toBe(false);
        expect(t2Scene.firstDivergence?.rootCause).toBe("missing_knowledge");

        const t3Scene = run1.tasks
          .find((t) => t.taskId === "task-misrouted")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(t3Scene.passed).toBe(false);
        expect(t3Scene.firstDivergence?.rootCause).toBe("routing_error");

        const fxDoc = "docs/cross-border-fx.md";
        await seed(
          owner,
          kbId,
          fxDoc,
          mdDoc(
            "Guide",
            "跨境换汇退款规范",
            "Cross-border FX refund rules.",
            `## 汇率锁定\n\n${fxFact}。超期后按实时牌价重新锁汇。`,
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: fxDoc });
        const fxScene = asRecord(
          (
            await owner.post(kb(kbId, "/scenarios"), {
              title: "跨境换汇退款",
              domain: domainPath,
              owner: "支付交易组",
              aliases: ["跨境换汇退款汇率锁定窗口"],
              body: `${fxFact}。\n\n## 换汇规则\n\n按交易发生时锁定的中间价退回。`,
              steps: [{ action: "核对跨境换汇退款规范", page: fxDoc }],
            })
          ).page,
        );
        expect(String(fxScene.path)).toBe(fxSceneExpected);
        await owner.post(kb(kbId, "/pages/verify"), {
          page: fxSceneExpected,
          publish: true,
        });

        const rerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: run1.id,
            rootCauses: ["missing_knowledge"],
            sutVersion: "sut-1.1.0",
            name: "LiveX Rerun After FX KB Fix",
            save: true,
          }),
        );

        expect(rerun.parentRunId).toBe(run1.id);
        expect(rerun.datasetVersion).toBe("ds-livex-2026.1");
        expect(rerun.evaluatorVersion).toBe("eval-1.0.0");
        expect(rerun.sutVersion).toBe("sut-1.1.0");
        expect(rerun.rerunTaskCount).toBe(1);

        const rerunT1 = rerun.tasks.find(
          (t) => t.taskId === "task-scenario-rule",
        )!;
        const rerunT2 = rerun.tasks.find(
          (t) => t.taskId === "task-uncovered-missing-kb",
        )!;
        const rerunT3 = rerun.tasks.find((t) => t.taskId === "task-misrouted")!;
        expect(rerunT1.reusedFromParent).toBe(true);
        expect(rerunT3.reusedFromParent).toBe(true);
        expect(rerunT2.reusedFromParent).not.toBe(true);
        expect(rerunT2.arms.find((a) => a.arm === "scenario-kb")?.passed).toBe(
          true,
        );

        const sceneSummary = rerun.armSummaries.find(
          (s) => s.arm === "scenario-kb",
        )!;
        expect(sceneSummary.overallDelta ?? 0).toBeGreaterThan(0);
        expect(sceneSummary.passRateDelta ?? 0).toBeGreaterThan(0);

        const historyHttp = S.BenchmarkHistorySchema.parse(
          await api.get(kb(kbId, "/benchmarks")),
        );
        expect(historyHttp.items.length).toBeGreaterThanOrEqual(2);
        expect(historyHttp.items.some((r) => r.id === rerun.id)).toBe(true);

        const historyMcp = S.BenchmarkHistorySchema.parse(
          await api.mcpTool("kb_benchmark_runs", { kbId }, "?profile=read"),
        );
        expect(historyMcp.items.some((r) => r.id === run1.id)).toBe(true);

        const detailMcp = S.BenchmarkRunSchema.parse(
          await api.mcpTool(
            "kb_benchmark_runs",
            { kbId, runId: rerun.id },
            "?profile=agent",
          ),
        );
        expect(detailMcp.id).toBe(rerun.id);
        expect(detailMcp.parentRunId).toBe(run1.id);

        const mcpRun = S.BenchmarkRunSchema.parse(
          await api.mcpTool(
            "kb_benchmark_run",
            {
              kbId,
              name: "MCP Triggered Benchmark",
              datasetVersion: "ds-livex-2026.1",
              sutVersion: "sut-1.1.0",
              evaluatorVersion: "eval-1.0.0",
              arms: ["no-kb", "scenario-kb"],
              executionMode: "deterministic-sim",
              save: true,
              tasks: [
                {
                  id: "mcp-fx-check",
                  title: "MCP FX Check",
                  query: "跨境换汇退款汇率锁定窗口",
                  expectedScenarios: [fxSceneExpected],
                  requiredFacts: [fxFact],
                },
              ],
            },
            "?profile=full",
          ),
        );
        expect(
          mcpRun.tasks[0]?.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(true);
      },
    );

    test(
      "Wave 2 EvalSuite lifecycle: generation, immutability, abstentions, RBAC, REST/CLI/MCP parity, and leakage guard",
      { timeout: 90_000 },
      async () => {
        const kbId = await mkKb(owner, "Wave2 Standardized Eval KB");

        const repoDir = harness.initGitRepo(
          "okfkb-wave2-eval-repo-",
          {
            "src/settlement-callback.ts": [
              "export function processSettlementCallback(batchId: string) {",
              '  if (isFlagActive("gray_settlement_lock_v2")) {',
              "    return acquireLedgerLock(batchId);",
              "  }",
              "  return enqueueReconciliation(batchId);",
              "}",
              "export function acquireLedgerLock(batchId: string) {",
              "  return `ledger-lock:${batchId}`;",
              "}",
              "export function enqueueReconciliation(batchId: string) {",
              "  return `reconcile:${batchId}`;",
              "}",
              "",
            ].join("\n"),
            "config/settlement-flags.json": JSON.stringify(
              {
                environments: ["prod-sg"],
                gray_settlement_lock_v2: {
                  enabled: true,
                  environments: ["prod-sg"],
                },
              },
              null,
              2,
            ),
          },
          "Seed wave2 eval repo",
        );
        const repoSha = gitHead(repoDir);
        const gitSrc = asRecord(
          (
            await owner.post(
              kb(kbId, "/sources"),
              { type: "git", name: "settlement-service", uri: repoDir },
              201,
            )
          ).source,
        );
        const repoUri = String(gitSrc.uri ?? repoDir);

        const implDoc = "docs/settlement-callback-guide.md";
        await seed(
          owner,
          kbId,
          implDoc,
          `---\ntype: Reference\ntitle: 跨境清算回调锁机制\nstatus: stable\nsources:\n  - resource: repo://src/settlement-callback.ts\n---\n\n# 跨境清算回调锁机制\n\n## 幂等账务约束\n\n跨境清算回调在写入总账前必须通过分布式幂等锁校验，防止同一批次重复记账。\n`,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: implDoc,
        });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "跨境资金清算",
                owner: "清算平台组",
                body: "## 域边界\n\n清算平台严禁绕过批次幂等锁直接修改商户待结算余额。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenarioPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "渠道清算回调幂等入账",
                domain: domainPath,
                owner: "清算平台组",
                aliases: ["清算回调入账", "settlement-callback-posting"],
                body: [
                  "渠道清算回调重复投递时必须保持幂等返回，严禁重复入账或跳过账务核对。",
                  "",
                  "## 执行链路",
                  "",
                  "在 prod-sg 开启 gray_settlement_lock_v2 灰度后走同步锁主链路处理。",
                ].join("\n"),
                steps: [
                  {
                    action: "核对跨境清算回调锁机制实现",
                    page: implDoc,
                    kind: "api",
                    symbol: "processSettlementCallback",
                    chainId: "settlement-sync",
                  },
                ],
                chains: [
                  {
                    id: "settlement-sync",
                    name: "同步入账主链",
                    entry: "processSettlementCallback",
                    kind: "sync",
                    controlIds: ["ctrl-settlement-lock-v2"],
                    steps: [
                      {
                        action: "核对跨境清算回调锁机制实现",
                        page: implDoc,
                        kind: "api",
                        symbol: "processSettlementCallback",
                        chainId: "settlement-sync",
                      },
                    ],
                  },
                ],
                controls: [
                  {
                    id: "ctrl-settlement-lock-v2",
                    kind: "gray_release",
                    key: "gray_settlement_lock_v2",
                    environments: ["prod-sg"],
                    condition: "prod-sg 灰度开启清算回调幂等锁保护",
                    resource: "repo://config/settlement-flags.json",
                    defaultValue: "true",
                  },
                ],
                repoBaselines: [
                  {
                    repository: repoUri,
                    sourceId: String(gitSrc.id),
                    commitSha: repoSha,
                    environment: "prod-sg",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenarioPath,
          publish: true,
        });

        const headSha0 = (
          await runtime.kbService.storageManager.getKbStorage(kbId).getHeadSha()
        )?.trim();
        expect(headSha0).toMatch(/^[0-9a-f]{40}$/iu);

        const genRes = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "Wave 2 Standardized Suite",
            description: "Immutable routing + context-and-planning benchmark",
            kind: "both",
            includeAbstentions: true,
            abstentionCount: 2,
            save: true,
          }),
        );
        expect(genRes.saved).toBe(true);
        const suite = genRes.suite;
        crossKbSuiteId = suite.id;
        expect(suite.kind).toBe("both");
        expect(suite.positiveCount).toBeGreaterThanOrEqual(1);
        expect(suite.abstentionCount).toBeGreaterThanOrEqual(1);
        expect(suite.leakageReport.passed).toBe(true);
        expect(
          suite.leakageReport.findings.filter((f) => f.severity === "error"),
        ).toHaveLength(0);
        expect(suite.provenance.benchmarkScopeLabel).toBe(
          "context-and-planning",
        );
        expect(suite.generatedFromRevisionSha).toBe(headSha0);
        expect(suite.benchmarkTasks.length).toBeGreaterThanOrEqual(1);
        for (const task of suite.benchmarkTasks) {
          expect(task.expectedDomains).toBeUndefined();
          expect(task.expectedScenarios).toBeUndefined();
          expect(task.expectedRepos).toBeUndefined();
          expect(task.expectedChains).toBeUndefined();
          expect(task.scenario).toBeUndefined();
          expect(task.chain).toBeUndefined();
        }

        const fetchedSuite = S.EvalSuiteSchema.parse(
          await api.get(kb(kbId, `/eval-suites/${suite.id}`)),
        );
        expect(fetchedSuite).toEqual(suite);
        await api.go("PUT", kb(kbId, `/eval-suites/${suite.id}`), 404, {
          name: "Mutated Suite",
        });
        await api.go("PATCH", kb(kbId, `/eval-suites/${suite.id}`), 404, {
          name: "Mutated Suite",
        });

        const viewerListRaw = await viewer.get(kb(kbId, "/eval-suites"));
        const viewerList = S.EvalSuiteListResponseSchema.parse(viewerListRaw);
        expect(viewerList.items.some((s) => s.id === suite.id)).toBe(true);
        const rawSummary = recs(viewerListRaw.items).find(
          (i) => i.id === suite.id,
        )!;
        expect("routingCases" in rawSummary).toBe(false);
        expect("benchmarkTasks" in rawSummary).toBe(false);

        const viewerMcpListRaw = await viewer.mcpTool(
          "kb_eval_suites",
          { kbId },
          "?profile=read",
        );
        const viewerMcpList =
          S.EvalSuiteListResponseSchema.parse(viewerMcpListRaw);
        expect(viewerMcpList.items.some((s) => s.id === suite.id)).toBe(true);
        const rawMcpSummary = recs(viewerMcpListRaw.items).find(
          (i) => i.id === suite.id,
        )!;
        expect("routingCases" in rawMcpSummary).toBe(false);
        expect("benchmarkTasks" in rawMcpSummary).toBe(false);

        await viewer.go("GET", kb(kbId, `/eval-suites/${suite.id}`), 403);
        await viewer.go("POST", kb(kbId, "/eval-suites/generate"), 403, {
          kind: "routing",
          save: false,
        });
        await viewer.go("POST", kb(kbId, `/eval-suites/${suite.id}/run`), 403, {
          kind: "routing",
          save: false,
        });
        await viewer.go("DELETE", kb(kbId, `/eval-suites/${suite.id}`), 403);

        const viewerMcpDetail = await viewer.mcp(
          "tools/call",
          {
            name: "kb_eval_suites",
            arguments: { kbId, suiteId: suite.id },
          },
          "?profile=read",
        );
        expect(viewerMcpDetail.status).toBe(200);
        const viewerMcpDetailRes = asRecord(viewerMcpDetail.json?.result);
        expect(viewerMcpDetailRes.isError).toBe(true);
        const viewerMcpErr = JSON.parse(
          String(asRecord(asArray(viewerMcpDetailRes.content)[0]).text),
        ) as Rec;
        expect(viewerMcpErr.status).toBe(403);

        const restRun1 = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${suite.id}/run`), {
            kind: "both",
            executionMode: "deterministic-sim",
          }),
        );
        expect(restRun1.suiteId).toBe(suite.id);
        expect(restRun1.generatedFromRevisionSha).toBe(headSha0);
        expect(restRun1.evaluatedRevisionSha).toBe(headSha0);
        expect(typeof restRun1.evaluationRunId).toBe("string");
        expect(typeof restRun1.benchmarkRunId).toBe("string");
        expect(restRun1.routingRun).toBeDefined();
        expect(restRun1.benchmarkRun).toBeDefined();
        expect(restRun1.routingRun!.evaluatedRevisionSha).toBe(headSha0);
        expect(restRun1.benchmarkRun!.evaluatedRevisionSha).toBe(headSha0);
        expect(restRun1.benchmarkRun!.executionMode).toBe("deterministic-sim");

        const r1Scores = restRun1.routingRun!.scores;
        expect(r1Scores.abstentionTotal).toBeGreaterThanOrEqual(1);
        expect(r1Scores.abstentionPassed).toBeGreaterThanOrEqual(1);
        expect(r1Scores.abstentionRate).toBe(1);
        expect(r1Scores.positive).toBe(suite.positiveCount);
        expect(r1Scores.total).toBe(
          suite.positiveCount + suite.abstentionCount,
        );
        expect(r1Scores.coverage).toBe(
          r1Scores.positive ? r1Scores.covered / r1Scores.positive : null,
        );

        const persistedRouting1 = S.EvaluationRunSchema.parse(
          await api.get(
            kb(kbId, `/scenarios/evaluations/${restRun1.evaluationRunId!}`),
          ),
        );
        expect(persistedRouting1.suiteId).toBe(suite.id);
        expect(persistedRouting1.evaluatedRevisionSha).toBe(headSha0);
        const persistedBench1 = S.BenchmarkRunSchema.parse(
          await api.get(kb(kbId, `/benchmarks/${restRun1.benchmarkRunId!}`)),
        );
        expect(persistedBench1.suiteId).toBe(suite.id);
        expect(persistedBench1.evaluatedRevisionSha).toBe(headSha0);
        expect(persistedBench1.datasetVersion).toBe(suite.datasetVersion);

        await seed(
          owner,
          kbId,
          "docs/settlement-revision-note.md",
          mdDoc(
            "Guide",
            "清算修订说明",
            "Revision advancement marker.",
            "## 修订说明\n\n本次更新推进知识库 Git HEAD 版本，验证同一不可变评测集在新版本上执行。",
          ),
        );
        const headSha1 = (
          await runtime.kbService.storageManager.getKbStorage(kbId).getHeadSha()
        )?.trim();
        expect(headSha1).toMatch(/^[0-9a-f]{40}$/iu);
        expect(headSha1).not.toBe(headSha0);

        const restRun2 = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${suite.id}/run`), {
            kind: "both",
            executionMode: "deterministic-sim",
          }),
        );
        expect(restRun2.generatedFromRevisionSha).toBe(headSha0);
        expect(restRun2.evaluatedRevisionSha).toBe(headSha1);
        expect(restRun2.evaluatedRevisionSha).not.toBe(
          suite.generatedFromRevisionSha,
        );
        expect(restRun2.routingRun!.evaluatedRevisionSha).toBe(headSha1);
        expect(restRun2.benchmarkRun!.evaluatedRevisionSha).toBe(headSha1);

        const cliCwd = harness.tmpDir("okfkb-wave2-cli-cwd-");
        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-wave2-cli-cfg-"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: adminSecretKey,
          NO_COLOR: "1",
        });
        const cliJson = async (args: string[]) => {
          const r = await runCliAsync(args, cliCwd, cliEnv);
          expect(r.exitCode).toBe(0);
          return JSON.parse(r.stdout) as Rec;
        };

        const cliSuites = S.EvalSuiteListResponseSchema.parse(
          await cliJson(["eval", "suites", "--kb", kbId, "--json"]),
        );
        expect(cliSuites.items.some((s) => s.id === suite.id)).toBe(true);

        const cliSuite = S.EvalSuiteSchema.parse(
          await cliJson(["eval", "suite", suite.id, "--kb", kbId, "--json"]),
        );
        expect(cliSuite).toEqual(suite);

        const cliRun = S.EvalSuiteRunResponseSchema.parse(
          await cliJson([
            "eval",
            "run",
            suite.id,
            "--kb",
            kbId,
            "--mode",
            "deterministic-sim",
            "--json",
          ]),
        );
        expect(cliRun.suiteId).toBe(suite.id);
        expect(cliRun.evaluatedRevisionSha).toBe(headSha1);
        expect(typeof cliRun.evaluationRunId).toBe("string");
        expect(typeof cliRun.benchmarkRunId).toBe("string");
        expect(cliRun.routingRun!.scores.passed).toBe(
          restRun2.routingRun!.scores.passed,
        );
        expect(cliRun.routingRun!.scores.abstentionRate).toBe(1);
        expect(cliRun.benchmarkRun!.executionMode).toBe("deterministic-sim");

        const cliHistRaw = await cliJson([
          "eval",
          "history",
          "--kb",
          kbId,
          "--json",
        ]);
        const cliHistRouting = S.EvaluationHistorySchema.parse(
          cliHistRaw.routing,
        );
        const cliHistBench = S.BenchmarkHistorySchema.parse(
          cliHistRaw.benchmark,
        );
        expect(
          cliHistRouting.items.some((r) => r.id === cliRun.evaluationRunId),
        ).toBe(true);
        expect(
          cliHistBench.items.some((r) => r.id === cliRun.benchmarkRunId),
        ).toBe(true);

        const cliShowRouting = S.EvaluationRunSchema.parse(
          await cliJson([
            "eval",
            "show",
            cliRun.evaluationRunId!,
            "--kb",
            kbId,
            "--json",
          ]),
        );
        expect(cliShowRouting.id).toBe(cliRun.evaluationRunId);
        expect(cliShowRouting.suiteId).toBe(suite.id);
        expect(cliShowRouting.evaluatedRevisionSha).toBe(headSha1);

        const cliShowBench = S.BenchmarkRunSchema.parse(
          await cliJson([
            "eval",
            "show",
            cliRun.benchmarkRunId!,
            "--kb",
            kbId,
            "--json",
          ]),
        );
        expect(cliShowBench.id).toBe(cliRun.benchmarkRunId);
        expect(cliShowBench.suiteId).toBe(suite.id);
        expect(cliShowBench.evaluatedRevisionSha).toBe(headSha1);

        const cliTrace = S.BenchmarkRunSchema.parse(
          await cliJson([
            "eval",
            "trace",
            cliRun.benchmarkRunId!,
            "--kb",
            kbId,
            "--arm",
            "scenario-kb",
            "--json",
          ]),
        );
        expect(cliTrace.tasks.length).toBeGreaterThanOrEqual(1);
        for (const task of cliTrace.tasks) {
          expect(task.arms).toHaveLength(1);
          expect(task.arms[0]?.arm).toBe("scenario-kb");
          expect(task.arms[0]?.trace.map((e) => e.stage)).toEqual([
            "understand",
            "route",
            "retrieve",
            "verify",
            "plan",
            "code",
            "test",
          ]);
        }

        const cliRerun = S.BenchmarkRunSchema.parse(
          await cliJson([
            "eval",
            "rerun",
            cliRun.benchmarkRunId!,
            "--kb",
            kbId,
            "--all",
            "--json",
          ]),
        );
        expect(cliRerun.parentRunId).toBe(cliRun.benchmarkRunId);
        expect(cliRerun.rerunTaskCount).toBe(suite.benchmarkTasks.length);
        expect(cliRerun.datasetVersion).toBe(suite.datasetVersion);
        expect(cliRerun.evaluatedRevisionSha).toBe(headSha1);

        const cliNoSaveGen = S.GenerateEvalSuiteResponseSchema.parse(
          await cliJson([
            "eval",
            "generate",
            "--kb",
            kbId,
            "--kind",
            "routing",
            "--no-save",
            "--json",
          ]),
        );
        expect(cliNoSaveGen.saved).toBe(false);
        expect(cliNoSaveGen.suite.kind).toBe("routing");
        expect(cliNoSaveGen.suite.benchmarkTasks).toHaveLength(0);
        expect(cliNoSaveGen.suite.positiveCount).toBeGreaterThanOrEqual(1);
        const afterNoSave = S.EvalSuiteListResponseSchema.parse(
          await api.get(kb(kbId, "/eval-suites")),
        );
        expect(
          afterNoSave.items.some((s) => s.id === cliNoSaveGen.suite.id),
        ).toBe(false);

        for (const restrictedProfile of ["read", "agent"] as const) {
          const adminMcpListRaw = await api.mcpTool(
            "kb_eval_suites",
            { kbId },
            `?profile=${restrictedProfile}`,
          );
          const adminMcpList =
            S.EvalSuiteListResponseSchema.parse(adminMcpListRaw);
          expect(adminMcpList.items.some((s) => s.id === suite.id)).toBe(true);
          const adminSummary = recs(adminMcpListRaw.items).find(
            (i) => i.id === suite.id,
          )!;
          expect("routingCases" in adminSummary).toBe(false);
          expect("benchmarkTasks" in adminSummary).toBe(false);

          const restrictedDetail = await api.mcp(
            "tools/call",
            {
              name: "kb_eval_suites",
              arguments: { kbId, suiteId: suite.id },
            },
            `?profile=${restrictedProfile}`,
          );
          expect(restrictedDetail.status).toBe(200);
          const restrictedRes = asRecord(restrictedDetail.json?.result);
          expect(restrictedRes.isError).toBe(true);
          const restrictedErr = JSON.parse(
            String(asRecord(asArray(restrictedRes.content)[0]).text),
          ) as Rec;
          expect(restrictedErr.status).toBe(403);
          expect(restrictedErr.error).toBe("forbidden");
        }

        const mcpDetailFull = S.EvalSuiteSchema.parse(
          await api.mcpTool(
            "kb_eval_suites",
            { kbId, suiteId: suite.id },
            "?profile=full",
          ),
        );
        expect(mcpDetailFull).toEqual(suite);

        const mcpGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.mcpTool(
            "kb_eval_generate",
            { kbId, kind: "routing", save: false },
            "?profile=full",
          ),
        );
        expect(mcpGen.saved).toBe(false);
        expect(mcpGen.suite.positiveCount).toBeGreaterThanOrEqual(1);
        expect(mcpGen.suite.leakageReport.passed).toBe(true);

        const mcpSuiteRun = S.EvalSuiteRunResponseSchema.parse(
          await api.mcpTool(
            "kb_eval_run",
            {
              kbId,
              suiteId: suite.id,
              kind: "both",
              executionMode: "deterministic-sim",
            },
            "?profile=full",
          ),
        );
        expect(mcpSuiteRun.suiteId).toBe(suite.id);
        expect(mcpSuiteRun.evaluatedRevisionSha).toBe(headSha1);
        expect(typeof mcpSuiteRun.evaluationRunId).toBe("string");
        expect(typeof mcpSuiteRun.benchmarkRunId).toBe("string");
        expect(mcpSuiteRun.routingRun!.scores.passed).toBe(
          restRun2.routingRun!.scores.passed,
        );
        expect(mcpSuiteRun.routingRun!.scores.abstentionRate).toBe(1);
        expect(mcpSuiteRun.benchmarkRun!.executionMode).toBe(
          "deterministic-sim",
        );

        const leakySuiteId = "suite_e2e_leaky_guard_01";
        const nowIso = new Date().toISOString();
        const leakySuite = S.EvalSuiteSchema.parse({
          id: leakySuiteId,
          workspaceId: wsId,
          kbId,
          name: "Leaky Guard Verification Suite",
          kind: "benchmark",
          datasetVersion: "suite-v1-leaky-01",
          generatedFromRevisionSha: headSha1!,
          routingCases: [],
          positiveCount: 0,
          abstentionCount: 0,
          benchmarkTasks: [
            {
              id: "task-leaky-fact",
              title: "Leaked Fact Task",
              query:
                "Verify SECRET-FACT-LEAK-TOKEN-9001 enforcement in settlement flow",
              requiredFacts: ["SECRET-FACT-LEAK-TOKEN-9001"],
            },
            {
              id: "task-leaky-scenario",
              title: "Scenario Discovery Bypass Task",
              query: "Review settlement callback idempotency guarantees",
              scenario: scenarioPath,
              requiredFacts: ["防止同一批次重复记账"],
            },
          ],
          leakageReport: {
            checkedTasks: 2,
            passed: false,
            findings: [
              {
                taskId: "task-leaky-fact",
                field: "query",
                severity: "error",
                leakedToken: "SECRET-FACT-LEAK-TOKEN-9001",
                message: "Query leaks requiredFact.",
              },
              {
                taskId: "task-leaky-scenario",
                field: "scenario",
                severity: "error",
                leakedToken: scenarioPath,
                message: "Task sets scenario bypass.",
              },
            ],
          },
          provenance: {
            generatorVersion: "eval-gen-v1",
            generatedFromRevisionSha: headSha1!,
            generatedAt: nowIso,
            sourceScenarioCount: 1,
            sourcePageCount: 1,
            llmEnriched: false,
            generationMode: "deterministic",
            benchmarkScopeLabel: "context-and-planning",
          },
          createdBy: "e2e-test",
          createdAt: nowIso,
        });
        await runtime.db.createEvalSuite(leakySuite);

        const leakyRes = await api.post(
          kb(kbId, `/eval-suites/${leakySuiteId}/run`),
          { executionMode: "deterministic-sim" },
          400,
        );
        const leakyErr = asRecord(leakyRes.error);
        expect(leakyErr.code).toBe("bad_request");
        const leakyFindings = recs(asRecord(leakyErr.details).findings);
        expect(leakyFindings.length).toBeGreaterThanOrEqual(2);
        expect(
          leakyFindings.some(
            (f) =>
              f.taskId === "task-leaky-fact" &&
              f.field === "query" &&
              f.severity === "error" &&
              f.leakedToken === "SECRET-FACT-LEAK-TOKEN-9001",
          ),
        ).toBe(true);
        expect(
          leakyFindings.some(
            (f) =>
              f.taskId === "task-leaky-scenario" &&
              f.field === "scenario" &&
              f.severity === "error" &&
              f.leakedToken === scenarioPath,
          ),
        ).toBe(true);

        const benchAfterLeak = S.BenchmarkHistorySchema.parse(
          await api.get(kb(kbId, "/benchmarks?page=1&pageSize=50")),
        );
        expect(
          benchAfterLeak.items.some((r) => r.suiteId === leakySuiteId),
        ).toBe(false);
      },
    );

    test(
      "Wave 2 opt-in post-sync auto-eval, relational suite_id, and delete protection (409 -> detach -> 200)",
      { timeout: 90_000 },
      async () => {
        const kbId = await mkKb(owner, "Wave2 Auto-Eval Sync KB");
        const policyDoc = "docs/clearing-guard.md";
        await seed(
          owner,
          kbId,
          policyDoc,
          mdDoc(
            "Reference",
            "清分对账幂等规范",
            "Clearing reconciliation idempotency policy.",
            "## 清分对账规则\n\n清分批次对账单必须在终态校验通过后才允许触发出款指令，避免资金重复划拨。",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: policyDoc,
        });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "资金清分对账",
                owner: "清分研发组",
                body: "## 域边界\n\n清分对账域严禁在未完成终态核验前下发银行出款指令。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "清分批次终态核验与出款",
                domain: domainPath,
                owner: "清分研发组",
                aliases: ["清分对账出款", "clearing-batch-payout"],
                body: "清分批次必须先校验对账终态并通过幂等锁保护后再发起出款。\n",
                steps: [
                  {
                    action: "核对清分对账幂等规范",
                    page: policyDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "Auto-Eval Post-Sync Suite",
            kind: "both",
            includeAbstentions: true,
            abstentionCount: 1,
            save: true,
          }),
        );
        const suite = gen.suite;

        const ghSha = "evalsync1234567890abcdef";
        const ghBlobSha = "blob-eval-sync-001";
        const ghMarkdown =
          "# Automated Payout Monitoring\n\n## Cutoff Alerts\n\nAutomated clearing monitors raise alerts whenever T+1 reconciliation batches lag behind bank cutoff windows.\n";
        const mockGh = Bun.serve({
          port: 0,
          fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/eval-sync-docs") {
              return Response.json({
                id: 707,
                name: "eval-sync-docs",
                full_name: "acme/eval-sync-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/eval-sync-docs",
              });
            }
            if (p === "/repos/acme/eval-sync-docs/commits/main") {
              return Response.json({ sha: ghSha });
            }
            if (p === `/repos/acme/eval-sync-docs/git/trees/${ghSha}`) {
              return Response.json({
                sha: ghSha,
                truncated: false,
                tree: [
                  {
                    path: "docs/payout-monitoring.md",
                    type: "blob",
                    sha: ghBlobSha,
                    size: Buffer.byteLength(ghMarkdown, "utf8"),
                  },
                ],
              });
            }
            if (
              p ===
              "/repos/acme/eval-sync-docs/contents/docs/payout-monitoring.md"
            ) {
              return Response.json({
                path: "docs/payout-monitoring.md",
                sha: ghBlobSha,
                encoding: "base64",
                content: Buffer.from(ghMarkdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });

        try {
          const mockOrigin = `http://127.0.0.1:${mockGh.port}`;
          const connPayload = {
            name: "Eval Auto-Sync Repo",
            type: "github",
            autoCompile: true,
            autoGenerateScenarios: false,
            config: {
              baseUrl: mockOrigin,
              owner: "acme",
              repo: "eval-sync-docs",
              branch: "main",
              pathPrefixes: ["docs"],
              token: "ghp_eval_sync_token",
            },
          };

          expect(crossKbSuiteId.length).toBeGreaterThan(0);
          await owner.post(
            kb(kbId, "/sync-connections"),
            { ...connPayload, autoEvalSuiteId: crossKbSuiteId },
            400,
          );
          await viewer.post(
            kb(kbId, "/sync-connections"),
            { ...connPayload, autoEvalSuiteId: suite.id },
            403,
          );
          await syncOnly.post(
            kb(kbId, "/sync-connections"),
            { ...connPayload, autoEvalSuiteId: suite.id },
            403,
          );

          const createdConn = S.ExternalSyncConnectionSchema.parse(
            (
              await owner.post(
                kb(kbId, "/sync-connections"),
                { ...connPayload, autoEvalSuiteId: suite.id },
                201,
              )
            ).connection,
          );
          expect(createdConn.autoEvalSuiteId).toBe(suite.id);

          await syncOnly.patch(
            kb(kbId, `/sync-connections/${createdConn.id}`),
            { autoEvalSuiteId: null },
            403,
          );
          await syncOnly.post(
            kb(kbId, `/sync-connections/${createdConn.id}/run`),
            {},
            403,
          );

          const delConflict = await api.del(
            kb(kbId, `/eval-suites/${suite.id}`),
            409,
          );
          expect(asRecord(delConflict.error).code).toBe("conflict");
          expect(
            S.EvalSuiteSchema.parse(
              await api.get(kb(kbId, `/eval-suites/${suite.id}`)),
            ).id,
          ).toBe(suite.id);

          const syncRes = await owner.post(
            kb(kbId, `/sync-connections/${createdConn.id}/run`),
            {},
            200,
          );
          expect(asRecord(syncRes.syncRun).status).toBe("success");
          expect(syncRes.compileJob).toBeTruthy();

          const isTerminal = (st: S.ProvisionRunStatus) =>
            st === "completed" || st === "partial" || st === "failed";
          let completedOp: S.ProvisioningOperation | undefined;
          for (const end = Date.now() + 45_000; Date.now() < end;) {
            const opsRes = S.ProvisioningOperationListResponseSchema.parse(
              await owner.get(
                `/api/v1/workspaces/${wsId}/sync/operations?kbId=${encodeURIComponent(kbId)}&connectionId=${encodeURIComponent(createdConn.id)}`,
              ),
            );
            const latest = opsRes.operations[0];
            if (latest && isTerminal(latest.status)) {
              completedOp = latest;
              break;
            }
            await Bun.sleep(150);
          }

          expect(completedOp).toBeDefined();
          expect(completedOp!.status).toBe("completed");
          expect(completedOp!.stages.compile.status).toBe("completed");
          expect(completedOp!.stages.eval?.status).toBe("completed");
          expect(typeof completedOp!.evalEvaluationRunId).toBe("string");
          expect(typeof completedOp!.evalBenchmarkRunId).toBe("string");

          const finalHeadSha = (
            await runtime.kbService.storageManager
              .getKbStorage(kbId)
              .getHeadSha()
          )?.trim();
          expect(finalHeadSha).toMatch(/^[0-9a-f]{40}$/iu);
          expect(completedOp!.evaluatedRevisionSha).toBe(finalHeadSha);
          expect(finalHeadSha).not.toBe(suite.generatedFromRevisionSha);

          const autoRoutingId = completedOp!.evalEvaluationRunId!;
          const autoBenchId = completedOp!.evalBenchmarkRunId!;
          const autoRouting = S.EvaluationRunSchema.parse(
            await api.get(kb(kbId, `/scenarios/evaluations/${autoRoutingId}`)),
          );
          expect(autoRouting.suiteId).toBe(suite.id);
          expect(autoRouting.evaluatedRevisionSha).toBe(finalHeadSha);
          expect(autoRouting.scores.abstentionRate).toBe(1);

          const autoBench = S.BenchmarkRunSchema.parse(
            await api.get(kb(kbId, `/benchmarks/${autoBenchId}`)),
          );
          expect(autoBench.suiteId).toBe(suite.id);
          expect(autoBench.evaluatedRevisionSha).toBe(finalHeadSha);
          expect(autoBench.executionMode).toBe("deterministic-sim");
          expect(autoBench.datasetVersion).toBe(suite.datasetVersion);

          const prevAnthropicKey = runtime.config.anthropicApiKey;
          runtime.config.anthropicApiKey = "sk-ant-e2e-must-not-invoke-llm";
          let forcedSimBenchId = "";
          try {
            const forcedSim = await runtime.kbService.runPostSyncAutoEval(
              kbId,
              suite.id,
              { expectedHeadSha: finalHeadSha },
            );
            expect(forcedSim.status).toBe("completed");
            expect(typeof forcedSim.benchmarkRunId).toBe("string");
            forcedSimBenchId = forcedSim.benchmarkRunId!;
          } finally {
            runtime.config.anthropicApiKey = prevAnthropicKey;
          }
          const forcedSimBench = S.BenchmarkRunSchema.parse(
            await api.get(kb(kbId, `/benchmarks/${forcedSimBenchId}`)),
          );
          expect(forcedSimBench.executionMode).toBe("deterministic-sim");
          expect(forcedSimBench.suiteId).toBe(suite.id);

          const detached = S.ExternalSyncConnectionSchema.parse(
            (
              await owner.patch(
                kb(kbId, `/sync-connections/${createdConn.id}`),
                { autoEvalSuiteId: null },
              )
            ).connection,
          );
          expect(detached.autoEvalSuiteId).toBeNull();

          const deleted = await api.del(
            kb(kbId, `/eval-suites/${suite.id}`),
            200,
          );
          expect(deleted).toEqual({ deleted: true, suiteId: suite.id });
          await api.go("GET", kb(kbId, `/eval-suites/${suite.id}`), 404);

          const routingAfterDelete = S.EvaluationRunSchema.parse(
            await api.get(kb(kbId, `/scenarios/evaluations/${autoRoutingId}`)),
          );
          expect(routingAfterDelete.suiteId).toBeNull();
          expect(routingAfterDelete.evaluatedRevisionSha).toBe(finalHeadSha);

          const benchAfterDelete = S.BenchmarkRunSchema.parse(
            await api.get(kb(kbId, `/benchmarks/${autoBenchId}`)),
          );
          expect(benchAfterDelete.suiteId).toBeNull();
          expect(benchAfterDelete.datasetVersion).toBe(suite.datasetVersion);
          expect(benchAfterDelete.evaluatedRevisionSha).toBe(finalHeadSha);

          const routingListAfterDelete = S.EvaluationHistorySchema.parse(
            await api.get(kb(kbId, "/scenarios/evaluations")),
          );
          expect(
            routingListAfterDelete.items.find((r) => r.id === autoRoutingId)
              ?.suiteId,
          ).toBeNull();
          const benchListAfterDelete = S.BenchmarkHistorySchema.parse(
            await api.get(kb(kbId, "/benchmarks")),
          );
          const benchSummaryAfterDelete = benchListAfterDelete.items.find(
            (r) => r.id === autoBenchId,
          );
          expect(benchSummaryAfterDelete?.suiteId).toBeNull();
          expect(benchSummaryAfterDelete?.datasetVersion).toBe(
            suite.datasetVersion,
          );
        } finally {
          mockGh.stop(true);
        }
      },
    );

    test(
      "Wave 2 regression (P1 #2): benchmark leakage scrubbing keeps protected targets and rejects short control keys",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(owner, "Wave2 P1-2 Leakage KB", "hybrid", "en");
        const repoDir = harness.initGitRepo(
          "okfkb-wave2-p1-2-repo-",
          {
            "src/mfa-guard.ts": [
              "export function enforceStepUpAuth(sessionId: string) {",
              '  if (isControlActive("MFA") && isControlActive("gray_mfa_enforce_v2")) {',
              "    return verifyTotpChallenge(sessionId);",
              "  }",
              "  return allowStandardSession(sessionId);",
              "}",
              "export function verifyTotpChallenge(sessionId: string) {",
              "  return `totp:${sessionId}`;",
              "}",
              "export function allowStandardSession(sessionId: string) {",
              "  return `std:${sessionId}`;",
              "}",
              "",
            ].join("\n"),
            "config/mfa-flags.json": JSON.stringify(
              {
                environments: ["prod-east"],
                MFA: { enabled: true },
                gray_mfa_enforce_v2: { enabled: true },
              },
              null,
              2,
            ),
          },
          "Seed P1-2 MFA repo",
        );
        const repoSha = gitHead(repoDir);
        const gitSrc = asRecord(
          (
            await owner.post(
              kb(kbId, "/sources"),
              { type: "git", name: "auth-service", uri: repoDir },
              201,
            )
          ).source,
        );
        const repoUri = String(gitSrc.uri ?? repoDir);

        const guideDoc = "docs/mfa-session-guide.md";
        await seed(
          owner,
          kbId,
          guideDoc,
          `---\ntype: Reference\ntitle: Step-Up Session Guard\nstatus: stable\nsources:\n  - resource: repo://src/mfa-guard.ts\n---\n\n# Step-Up Session Guard\n\n## Session Invariants\n\nElevated sessions expire automatically after fifteen minutes of inactivity and require revalidation before privilege escalation.\n`,
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: guideDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Identity Access",
                owner: "Security Platform",
                body: "## Boundary\n\nPrivileged account mutations require verified challenge completion.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title:
                  "Session Protection via src/mfa-guard.ts with gray_mfa_enforce_v2 and MFA",
                domain: domainPath,
                owner: "Security Platform",
                aliases: ["step-up-session-protection"],
                body: "Enforce challenge checks in src/mfa-guard.ts when gray_mfa_enforce_v2 and MFA are enabled.",
                steps: [
                  {
                    action: "Verify step-up session guard rules",
                    page: guideDoc,
                    kind: "api",
                    symbol: "enforceStepUpAuth",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-gray-mfa-v2",
                    kind: "gray_release",
                    key: "gray_mfa_enforce_v2",
                    environments: ["prod-east"],
                    condition:
                      "Gradual rollout requires step-up validation for privileged token refresh",
                    resource: "repo://config/mfa-flags.json",
                    defaultValue: "true",
                  },
                  {
                    id: "ctrl-mfa-short",
                    kind: "feature_flag",
                    key: "MFA",
                    environments: ["prod-east"],
                    condition:
                      "Require hardware or TOTP factor before issuing elevated tokens",
                    resource: "repo://config/mfa-flags.json",
                    defaultValue: "true",
                  },
                ],
                repoBaselines: [
                  {
                    repository: repoUri,
                    sourceId: String(gitSrc.id),
                    commitSha: repoSha,
                    environment: "prod-east",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "P1-2 Scrubbing Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        expect(gen.suite.leakageReport.passed).toBe(true);
        expect(
          gen.suite.leakageReport.findings.filter(
            (f) => f.severity === "error",
          ),
        ).toHaveLength(0);
        expect(gen.suite.benchmarkTasks).toHaveLength(1);

        const task = gen.suite.benchmarkTasks[0]!;
        expect(task.requiredPages).toContain(guideDoc);
        expect(task.requiredControls).toContain("gray_mfa_enforce_v2");
        expect(task.requiredControls).toContain("MFA");
        expect(task.requiredEvidenceResources).toContain(
          "repo://src/mfa-guard.ts",
        );

        const promptText = `${task.title}\n${task.query}`.toLowerCase();
        expect(promptText).not.toContain("src/mfa-guard.ts");
        expect(promptText).not.toContain("mfa-guard.ts");
        expect(promptText).not.toContain("docs/mfa-session-guide.md");
        expect(promptText).not.toContain("gray_mfa_enforce_v2");
        expect(/(?:^|[^a-z0-9_])mfa(?:$|[^a-z0-9_])/iu.test(promptText)).toBe(
          false,
        );

        const headSha = (
          await runtime.kbService.storageManager.getKbStorage(kbId).getHeadSha()
        )?.trim();
        expect(headSha).toMatch(/^[0-9a-f]{40}$/iu);
        const nowIso = new Date().toISOString();
        const shortLeakSuiteId = "suite_e2e_short_mfa_leak_01";
        await runtime.db.createEvalSuite(
          S.EvalSuiteSchema.parse({
            id: shortLeakSuiteId,
            workspaceId: wsId,
            kbId,
            name: "Stored Short Control Leakage Suite",
            kind: "benchmark",
            datasetVersion: "suite-v1-short-mfa-01",
            generatedFromRevisionSha: headSha!,
            routingCases: [],
            positiveCount: 0,
            abstentionCount: 0,
            benchmarkTasks: [
              {
                id: "task-short-mfa-leak",
                title: "Session Verification Planning",
                query:
                  "Verify how MFA enforcement impacts elevated session renewal.",
                requiredControls: ["MFA"],
              },
            ],
            leakageReport: {
              checkedTasks: 1,
              passed: true,
              findings: [],
            },
            provenance: {
              generatorVersion: "eval-gen-v1",
              generatedFromRevisionSha: headSha!,
              generatedAt: nowIso,
              sourceScenarioCount: 1,
              sourcePageCount: 1,
              llmEnriched: false,
              generationMode: "deterministic",
              benchmarkScopeLabel: "context-and-planning",
            },
            createdBy: "e2e-test",
            createdAt: nowIso,
          }),
        );

        const shortLeakRes = await api.post(
          kb(kbId, `/eval-suites/${shortLeakSuiteId}/run`),
          { executionMode: "deterministic-sim" },
          400,
        );
        const shortLeakErr = asRecord(shortLeakRes.error);
        expect(shortLeakErr.code).toBe("bad_request");
        const shortFindings = recs(asRecord(shortLeakErr.details).findings);
        expect(
          shortFindings.some(
            (f) =>
              f.taskId === "task-short-mfa-leak" &&
              f.field === "query" &&
              f.severity === "error" &&
              f.leakedToken === "MFA",
          ),
        ).toBe(true);
      },
    );

    test(
      "Wave 2 regression (P1 #3 & P2 #8): sibling scenario routing discrimination and multi step-level chainId expectations",
      { timeout: 60_000 },
      async () => {
        const siblingKbId = await mkKb(
          owner,
          "Wave2 P1-3 Sibling Routing KB",
          "hybrid",
          "en",
        );
        const refundsDoc = "docs/payments-refunds.md";
        const payoutsDoc = "docs/payments-payouts.md";
        await seed(
          owner,
          siblingKbId,
          refundsDoc,
          mdDoc(
            "Reference",
            "Card Refund Reversal Spec",
            "Card charge reversal rules.",
            "## Reversal Policy\n\nCustomer card refund reversals must settle back to the original payment instrument within five business days.",
          ),
        );
        await seed(
          owner,
          siblingKbId,
          payoutsDoc,
          mdDoc(
            "Reference",
            "Merchant Payout Batching Spec",
            "Merchant disbursement batching rules.",
            "## Disbursement Policy\n\nMerchant bank payouts aggregate settled clearing balances at daily cutoff before initiating ACH transfers.",
          ),
        );
        await owner.post(kb(siblingKbId, "/pages/verify"), {
          page: refundsDoc,
        });
        await owner.post(kb(siblingKbId, "/pages/verify"), {
          page: payoutsDoc,
        });

        const paymentsDomainPath = String(
          asRecord(
            (
              await owner.post(kb(siblingKbId, "/domains"), {
                title: "Payments",
                owner: "Payments Core",
                body: "## Boundary\n\nAll money movement operations require immutable ledger accounting.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(siblingKbId, "/pages/verify"), {
          page: paymentsDomainPath,
          publish: true,
        });

        const refundsScenePath = String(
          asRecord(
            (
              await owner.post(kb(siblingKbId, "/scenarios"), {
                title: "Refunds",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                aliases: ["customer-refund-reversal"],
                body: "Handle customer card charge reversals and refund settlement.",
                steps: [
                  {
                    action: "Review card refund reversal ledger rules",
                    page: refundsDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        const payoutsScenePath = String(
          asRecord(
            (
              await owner.post(kb(siblingKbId, "/scenarios"), {
                title: "Payouts",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                aliases: ["merchant-bank-disbursement"],
                body: "Handle merchant clearing balance disbursement and bank payout scheduling.",
                steps: [
                  {
                    action: "Review merchant bank payout cutoff rules",
                    page: payoutsDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(siblingKbId, "/pages/verify"), {
          page: refundsScenePath,
          publish: true,
        });
        await owner.post(kb(siblingKbId, "/pages/verify"), {
          page: payoutsScenePath,
          publish: true,
        });

        const siblingGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(siblingKbId, "/eval-suites/generate"), {
            name: "Payments Sibling Routing Suite",
            kind: "routing",
            includeAbstentions: false,
            save: true,
          }),
        );
        expect(siblingGen.suite.positiveCount).toBe(2);
        expect(siblingGen.suite.routingCases).toHaveLength(2);
        for (const c of siblingGen.suite.routingCases) {
          expect(c.strictLevels).toBe(true);
          expect(c.query.toLowerCase()).not.toContain("payments");
        }
        expect(
          new Set(siblingGen.suite.routingCases.flatMap((c) => c.expected)),
        ).toEqual(new Set([refundsScenePath, payoutsScenePath]));

        const siblingRun = S.EvalSuiteRunResponseSchema.parse(
          await api.post(
            kb(siblingKbId, `/eval-suites/${siblingGen.suite.id}/run`),
            { kind: "routing", save: false },
          ),
        );
        expect(siblingRun.routingRun).toBeDefined();
        expect(siblingRun.routingRun!.scores.total).toBe(2);
        expect(siblingRun.routingRun!.scores.passed).toBe(2);
        expect(siblingRun.routingRun!.scores.precision).toBe(1);
        expect(siblingRun.routingRun!.scores.recall).toBe(1);
        expect(siblingRun.routingRun!.scores.f1).toBe(1);
        for (const rc of siblingRun.routingRun!.cases) {
          expect(rc.outcome).toBe("pass");
          expect(rc.actual).toEqual(rc.expected);
          expect(rc.levelPass?.scenario).toBe(true);
          expect(rc.levelPass?.domain).toBe(true);
        }

        const chainKbId = await mkKb(
          owner,
          "Wave2 P2-8 Step ChainIds KB",
          "hybrid",
          "en",
        );
        const ingressDoc = "docs/order-intake.md";
        const settleDoc = "docs/order-settle.md";
        await seed(
          owner,
          chainKbId,
          ingressDoc,
          mdDoc(
            "Reference",
            "Order Intake Validation",
            "Order intake rules.",
            "## Intake\n\nIncoming checkout orders must pass inventory reservation before confirmation.",
          ),
        );
        await seed(
          owner,
          chainKbId,
          settleDoc,
          mdDoc(
            "Reference",
            "Order Settlement Finalization",
            "Order settlement rules.",
            "## Settlement\n\nConfirmed fulfillment batches emit immutable settlement journal entries.",
          ),
        );
        await owner.post(kb(chainKbId, "/pages/verify"), { page: ingressDoc });
        await owner.post(kb(chainKbId, "/pages/verify"), { page: settleDoc });

        const orderDomainPath = String(
          asRecord(
            (
              await owner.post(kb(chainKbId, "/domains"), {
                title: "Order Lifecycle",
                owner: "Fulfillment Eng",
                body: "## Boundary\n\nOrder state transitions must remain strictly monotonic.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(chainKbId, "/pages/verify"), {
          page: orderDomainPath,
          publish: true,
        });

        const orderScenePath = String(
          asRecord(
            (
              await owner.post(kb(chainKbId, "/scenarios"), {
                title: "Order Fulfillment Pipeline",
                domain: orderDomainPath,
                owner: "Fulfillment Eng",
                aliases: ["order-fulfillment-pipeline"],
                body: "Coordinates intake validation and settlement finalization across two step chains.",
                steps: [
                  {
                    action: "Validate order intake reservation",
                    page: ingressDoc,
                    kind: "api",
                    chainId: "intake-chain",
                  },
                  {
                    action: "Finalize order settlement journal",
                    page: settleDoc,
                    kind: "event",
                    chainId: "settle-chain",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(chainKbId, "/pages/verify"), {
          page: orderScenePath,
          publish: true,
        });

        const chainGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(chainKbId, "/eval-suites/generate"), {
            name: "Multi Step ChainId Suite",
            kind: "routing",
            includeAbstentions: false,
            save: true,
          }),
        );
        expect(chainGen.suite.routingCases).toHaveLength(1);
        const chainCase = chainGen.suite.routingCases[0]!;
        expect(chainCase.strictLevels).toBe(true);
        expect(new Set(chainCase.expectedChains)).toEqual(
          new Set(["intake-chain", "settle-chain"]),
        );

        const chainRun = S.EvalSuiteRunResponseSchema.parse(
          await api.post(
            kb(chainKbId, `/eval-suites/${chainGen.suite.id}/run`),
            { kind: "routing", save: false },
          ),
        );
        expect(chainRun.routingRun).toBeDefined();
        expect(chainRun.routingRun!.scores.passed).toBe(1);
        expect(chainRun.routingRun!.cases[0]?.outcome).toBe("pass");
        expect(new Set(chainRun.routingRun!.cases[0]?.actualChains)).toEqual(
          new Set(["intake-chain", "settle-chain"]),
        );
        expect(chainRun.routingRun!.cases[0]?.levelPass?.coreChain).toBe(true);
        expect(chainRun.routingRun!.scores.levels?.coreChain.f1).toBe(1);
      },
    );

    test(
      "Wave 2 regression (P1 #4 & P1 #6): cross-KB-only benchmark rejection and dirty working tree 409 fail-closed guard",
      { timeout: 60_000 },
      async () => {
        const refKbId = await mkKb(
          owner,
          "Wave2 P1-4 Shared Ref KB",
          "hybrid",
          "en",
        );
        const sharedDoc = "docs/shared-auth-spec.md";
        await seed(
          owner,
          refKbId,
          sharedDoc,
          mdDoc(
            "Reference",
            "Shared Identity Token Spec",
            "Cross-KB reference spec.",
            "## Token Validation\n\nAll services verify signed identity tokens against rotating JWKS keys.",
          ),
        );
        await owner.post(kb(refKbId, "/pages/verify"), { page: sharedDoc });

        const crossKbId = await mkKb(
          owner,
          "Wave2 P1-4 Cross-KB Consumer",
          "hybrid",
          "en",
        );
        const crossDomainPath = String(
          asRecord(
            (
              await owner.post(kb(crossKbId, "/domains"), {
                title: "Federated Access",
                owner: "Platform Core",
                body: "## Boundary\n\nFederated consumers delegate identity verification to the shared specification.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(crossKbId, "/pages/verify"), {
          page: crossDomainPath,
          publish: true,
        });

        const crossOnlyScenePath = String(
          asRecord(
            (
              await owner.post(kb(crossKbId, "/scenarios"), {
                title: "Delegated Cross-KB Verification",
                domain: crossDomainPath,
                owner: "Platform Core",
                body: "Delegates all validation steps to the external shared reference KB.",
                steps: [
                  {
                    action: "Follow shared identity token spec",
                    page: sharedDoc,
                    refKbId,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(crossKbId, "/pages/verify"), {
          page: crossOnlyScenePath,
          publish: true,
        });

        const rejectNoCriteria = await api.post(
          kb(crossKbId, "/eval-suites/generate"),
          {
            name: "Cross-KB Only Benchmark Should Reject",
            kind: "benchmark",
            save: false,
          },
          400,
        );
        expect(asRecord(rejectNoCriteria.error).code).toBe("bad_request");

        const localDoc = "docs/local-session-fallback.md";
        await seed(
          owner,
          crossKbId,
          localDoc,
          mdDoc(
            "Reference",
            "Local Session Fallback Policy",
            "Local verifiable fallback guide.",
            "## Fallback Rule\n\nLocal gateway caches public verification keys for ten minutes during upstream JWKS outages.",
          ),
        );
        await owner.post(kb(crossKbId, "/pages/verify"), { page: localDoc });

        const localScenePath = String(
          asRecord(
            (
              await owner.post(kb(crossKbId, "/scenarios"), {
                title: "Local Gateway Fallback Handling",
                domain: crossDomainPath,
                owner: "Platform Core",
                body: "Handles local gateway resilience when upstream key discovery degrades.",
                steps: [
                  {
                    action: "Inspect local session fallback policy",
                    page: localDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(crossKbId, "/pages/verify"), {
          page: localScenePath,
          publish: true,
        });

        const mixedGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(crossKbId, "/eval-suites/generate"), {
            name: "Mixed Local And Cross-KB Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        expect(mixedGen.suite.benchmarkTasks).toHaveLength(1);
        expect(mixedGen.suite.benchmarkTasks[0]?.requiredPages).toEqual([
          localDoc,
        ]);

        const kbRootDir =
          runtime.kbService.storageManager.getKbStorage(crossKbId).rootDir;
        const uncommittedFile = path.join(
          kbRootDir,
          "docs",
          "uncommitted-draft-between-submit-and-finish.md",
        );
        mkdirSync(path.dirname(uncommittedFile), { recursive: true });
        writeFileSync(
          uncommittedFile,
          "# Draft\n\nUncommitted draft simulating mid-session write.\n",
        );
        try {
          const dirtyGen = await api.post(
            kb(crossKbId, "/eval-suites/generate"),
            { kind: "routing", save: false },
            409,
          );
          expect(asRecord(dirtyGen.error).code).toBe("conflict");

          const dirtyRun = await api.post(
            kb(crossKbId, `/eval-suites/${mixedGen.suite.id}/run`),
            { executionMode: "deterministic-sim", save: false },
            409,
          );
          expect(asRecord(dirtyRun.error).code).toBe("conflict");
        } finally {
          rmSync(uncommittedFile, { force: true });
        }

        const cleanGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(crossKbId, "/eval-suites/generate"), {
            kind: "routing",
            includeAbstentions: false,
            save: false,
          }),
        );
        expect(cleanGen.suite.positiveCount).toBe(2);

        const cleanRun = S.EvalSuiteRunResponseSchema.parse(
          await api.post(
            kb(crossKbId, `/eval-suites/${mixedGen.suite.id}/run`),
            { executionMode: "deterministic-sim", save: false },
          ),
        );
        expect(cleanRun.benchmarkRun?.totalTasks).toBe(1);
      },
    );

    test(
      "Wave 2 regression (P2 #9, P2 #10 & P2 #11): abstention observation decoupling, tight-budget supply honesty, and benchmark rerun validation",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 P2-9-10-11 Eval Bench KB",
          "hybrid",
          "en",
        );
        const repoDir = harness.initGitRepo(
          "okfkb-wave2-p2-10-repo-",
          {
            "src/primer-1.ts": "export const PRIMER_STAGE_ONE = 1;\n",
            "src/primer-2.ts": "export const PRIMER_STAGE_TWO = 2;\n",
            "src/primer-3.ts": "export const PRIMER_STAGE_THREE = 3;\n",
            "src/primer-4.ts": "export const PRIMER_STAGE_FOUR = 4;\n",
            "src/trunc-late-handler.ts": [
              "export function confirmDualPhaseLedger(batchId: string) {",
              '  if (isFlagEnabled("flag_trunc_late_guard_v9")) {',
              "    return writeTwoPhaseCommit(batchId);",
              "  }",
              "  return rejectUnverifiedBatch(batchId);",
              "}",
              "export function writeTwoPhaseCommit(batchId: string) {",
              "  return `2pc:${batchId}`;",
              "}",
              "export function rejectUnverifiedBatch(batchId: string) {",
              "  return `reject:${batchId}`;",
              "}",
              "",
            ].join("\n"),
            "config/trunc-late-flags.json": JSON.stringify(
              {
                environments: ["prod-trunc"],
                flag_trunc_late_guard_v9: { enabled: true },
              },
              null,
              2,
            ),
          },
          "Seed P2-10 repo",
        );
        const repoSha = gitHead(repoDir);
        const gitSrc = asRecord(
          (
            await owner.post(
              kb(kbId, "/sources"),
              { type: "git", name: "trunc-ledger-service", uri: repoDir },
              201,
            )
          ).source,
        );
        const repoUri = String(gitSrc.uri ?? repoDir);

        const scenarioNarrative = Array.from(
          { length: 14 },
          (_, idx) =>
            `Operational checkpoint ${idx + 1} verifies partition telemetry windows, worker lease heartbeats, queue depth baselines, and journal sequence continuity prior to running ledger batch posting.`,
        ).join(" ");
        const primerDoc = "docs/trunc-primer-pad.md";
        await seed(
          owner,
          kbId,
          primerDoc,
          `---\ntype: Guide\ntitle: Ledger Preflight Primer\nstatus: stable\nsources:\n  - resource: repo://src/primer-1.ts\n  - resource: repo://src/primer-2.ts\n  - resource: repo://src/primer-3.ts\n  - resource: repo://src/primer-4.ts\n---\n\n# Ledger Preflight Primer\n\n## Preflight Telemetry\n\nPartition telemetry thresholds, heartbeat cadence, and backlog metrics must stay healthy before initiating batch runs.\n`,
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: primerDoc });

        const lateDoc = "docs/trunc-late-evidence.md";
        const lateFact =
          "TRUNC-LATE-VERIFIED-FACT: Secondary reconciliation ledger requires dual-phase confirmation.";
        await seed(
          owner,
          kbId,
          lateDoc,
          `---\ntype: Reference\ntitle: Dual Phase Reconciliation Target\nstatus: stable\nsources:\n  - resource: repo://src/trunc-late-handler.ts\n---\n\n# Dual Phase Reconciliation Target\n\n## Dual Phase Rule\n\n${lateFact}\n`,
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: lateDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Ledger Reconciliation",
                owner: "Ledger Platform",
                body: "## Boundary\n\nLedger entries require verified commit sequences before posting.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Dual Phase Reconciliation Workflow",
                domain: domainPath,
                owner: "Ledger Platform",
                aliases: ["dual-phase-reconciliation"],
                body: `## Preflight Narrative\n\n${scenarioNarrative}`,
                steps: [
                  {
                    action:
                      "Inspect primary partition telemetry thresholds, heartbeat cadence, and backlog metrics before entering batch execution",
                    page: primerDoc,
                    kind: "api",
                  },
                  {
                    action:
                      "Confirm queue lag histograms, consumer offset watermarks, and retry dead-letter capacities across shards",
                    page: primerDoc,
                    kind: "api",
                  },
                  {
                    action:
                      "Validate coordinator lease renewals, checkpoint timestamps, and compaction backpressure signals",
                    page: primerDoc,
                    kind: "api",
                  },
                  {
                    action:
                      "Review partition ownership handoffs, snapshot durability guarantees, and operator alert routing",
                    page: primerDoc,
                    kind: "api",
                  },
                  {
                    action:
                      "Check audit log sequence continuity and storage headroom before final commit",
                    page: primerDoc,
                    kind: "api",
                  },
                  {
                    action:
                      "Verify dual-phase reconciliation target implementation",
                    page: lateDoc,
                    kind: "api",
                    symbol: "confirmDualPhaseLedger",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-trunc-late",
                    kind: "feature_flag",
                    key: "flag_trunc_late_guard_v9",
                    environments: ["prod-trunc"],
                    condition:
                      "Require dual-phase confirmation guard before posting batch",
                    resource: "repo://config/trunc-late-flags.json",
                    defaultValue: "true",
                  },
                ],
                repoBaselines: [
                  {
                    repository: repoUri,
                    sourceId: String(gitSrc.id),
                    commitSha: repoSha,
                    environment: "prod-trunc",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const abstentionEval = S.EvaluationRunSchema.parse(
          await api.post(kb(kbId, "/scenarios/evaluate"), {
            name: "P2-9 Abstention Observation Eval",
            save: false,
            cases: [
              {
                query:
                  "How do paleoclimatologists calibrate Antarctic ice-core deuterium isotope ratios for Pleistocene temperature reconstruction?",
                expected: [],
                observation: {
                  reference:
                    "Reviewer marked final answer incorrect despite clean abstention.",
                  correct: false,
                },
              },
            ],
          }),
        );
        expect(abstentionEval.scores.abstentionTotal).toBe(1);
        expect(abstentionEval.scores.abstentionPassed).toBe(1);
        expect(abstentionEval.scores.abstentionRate).toBe(1);
        expect(abstentionEval.cases[0]?.actual).toEqual([]);
        expect(abstentionEval.cases[0]?.outcome).toBe("incorrect");
        expect(abstentionEval.scores.passed).toBe(0);
        expect(abstentionEval.scores.assessed).toBe(1);
        expect(abstentionEval.scores.answerAccuracy).toBe(0);

        const tightPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: 500,
            trust: "current",
          }),
        );
        expect(tightPack.budget.truncated).toBe(true);
        expect(tightPack.packedMarkdown).not.toContain(lateDoc);
        expect(tightPack.packedMarkdown).not.toContain(
          "flag_trunc_late_guard_v9",
        );
        expect(tightPack.packedMarkdown).not.toContain(
          "repo://src/trunc-late-handler.ts",
        );

        const truncTask: S.BenchmarkTaskSpec = {
          id: "task-trunc-honesty",
          title: "Dual Phase Reconciliation Verification",
          query: "dual-phase-reconciliation confirmDualPhaseLedger",
          expectedScenarios: [scenePath],
          requiredPages: [lateDoc],
          requiredControls: ["flag_trunc_late_guard_v9"],
          requiredEvidenceResources: ["repo://src/trunc-late-handler.ts"],
        };

        const tightBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "P2-10 Tight Budget Benchmark",
            datasetVersion: "ds-p2-10-tight",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 500,
            save: false,
            tasks: [truncTask],
          }),
        );
        const tightArm = tightBench.tasks[0]!.arms[0]!;
        expect(tightBench.maxTokens).toBe(500);
        expect(tightArm.passed).toBe(false);
        const tightRetrieve = tightArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        const tightVerify = tightArm.trace.find((e) => e.stage === "verify")!;
        expect(tightRetrieve.ok).toBe(false);
        expect(tightRetrieve.actual ?? "").not.toContain(lateDoc);
        expect(tightVerify.ok).toBe(false);
        expect(tightVerify.actual ?? "").not.toContain(
          "flag_trunc_late_guard_v9",
        );
        expect(tightVerify.actual ?? "").not.toContain(
          "repo://src/trunc-late-handler.ts",
        );

        const fullBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "P2-10 Full Budget Benchmark",
            datasetVersion: "ds-p2-10-full",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [truncTask],
          }),
        );
        const fullArm = fullBench.tasks[0]!.arms[0]!;
        expect(fullArm.passed).toBe(true);
        expect(fullArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        expect(fullArm.trace.find((e) => e.stage === "verify")?.ok).toBe(true);

        const baseRun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "P2-11 Custom MaxTokens Baseline",
            datasetVersion: "ds-p2-11-v1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 2400,
            save: true,
            tasks: [
              {
                id: "task-valid-rerun",
                title: "Dual Phase Reconciliation Passing Task",
                query: "dual-phase-reconciliation",
                expectedScenarios: [scenePath],
                requiredPages: [primerDoc],
              },
            ],
          }),
        );
        expect(baseRun.maxTokens).toBe(2400);
        expect(baseRun.tasks[0]?.arms[0]?.passed).toBe(true);

        const fetchedBase = S.BenchmarkRunSchema.parse(
          await api.get(kb(kbId, `/benchmarks/${baseRun.id}`)),
        );
        expect(fetchedBase.maxTokens).toBe(2400);
        const baseList = S.BenchmarkHistorySchema.parse(
          await api.get(kb(kbId, "/benchmarks")),
        );
        expect(baseList.items.find((r) => r.id === baseRun.id)?.maxTokens).toBe(
          2400,
        );

        const unknownTaskRes = await api.post(
          kb(kbId, "/benchmarks/rerun"),
          {
            parentRunId: baseRun.id,
            taskIds: ["nonexistent_task"],
          },
          400,
        );
        const unknownTaskErr = asRecord(unknownTaskRes.error);
        expect(unknownTaskErr.code).toBe("bad_request");
        expect(String(unknownTaskErr.message)).toContain("nonexistent_task");

        const zeroAffectedRes = await api.post(
          kb(kbId, "/benchmarks/rerun"),
          {
            parentRunId: baseRun.id,
          },
          400,
        );
        expect(asRecord(zeroAffectedRes.error).code).toBe("bad_request");

        const validRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: baseRun.id,
            taskIds: ["task-valid-rerun"],
            sutVersion: "sut-1.1.0",
            save: true,
          }),
        );
        expect(validRerun.parentRunId).toBe(baseRun.id);
        expect(validRerun.rerunTaskCount).toBe(1);
        expect(validRerun.maxTokens).toBe(2400);

        const fetchedRerun = S.BenchmarkRunSchema.parse(
          await api.get(kb(kbId, `/benchmarks/${validRerun.id}`)),
        );
        expect(fetchedRerun.maxTokens).toBe(2400);
        const rerunList = S.BenchmarkHistorySchema.parse(
          await api.get(kb(kbId, "/benchmarks")),
        );
        expect(
          rerunList.items.find((r) => r.id === validRerun.id)?.maxTokens,
        ).toBe(2400);
      },
    );

    test(
      "Wave 2 R2 regression (P1 #1): suite-backed benchmark RBAC and MCP profile guard before and after suite deletion",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R2 P1-1 Suite RBAC KB",
          "hybrid",
          "en",
        );
        const stepDoc = "docs/treasury-settlement-guard.md";
        await seed(
          owner,
          kbId,
          stepDoc,
          mdDoc(
            "Reference",
            "Treasury Settlement Guard",
            "Treasury settlement verification rules.",
            "## Settlement Verification\n\nOutbound treasury wires must pass dual-signature ledger verification before release.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: stepDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Treasury Wires",
                owner: "Treasury Eng",
                body: "## Boundary\n\nTreasury wires cannot bypass dual-signature verification.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Outbound Treasury Wire Release",
                domain: domainPath,
                owner: "Treasury Eng",
                aliases: ["treasury-wire-release"],
                body: "Validate dual-signature controls before releasing outbound treasury wires.",
                steps: [
                  {
                    action: "Verify treasury settlement guard rules",
                    page: stepDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-wire-dual-sig",
                    kind: "feature_flag",
                    key: "treasury_dual_sig_v1",
                    environments: ["prod-us"],
                    condition:
                      "Require dual-signature confirmation on outbound wires",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "R2 P1-1 Protected Benchmark Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        const suite = gen.suite;
        expect(suite.benchmarkTasks).toHaveLength(1);
        const suiteTaskId = suite.benchmarkTasks[0]!.id;

        const suiteRunRes = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${suite.id}/run`), {
            kind: "benchmark",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
          }),
        );
        const suiteBenchId = suiteRunRes.benchmarkRunId!;
        expect(suiteRunRes.benchmarkRun?.suiteId).toBe(suite.id);
        expect(suiteRunRes.benchmarkRun?.suiteBacked).toBe(true);

        const manualRun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R2 P1-1 Manual Non-Suite Benchmark",
            datasetVersion: "ds-r2-p1-1-manual",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
            tasks: [
              {
                id: "manual-wire-task",
                title: "Manual Treasury Wire Check",
                query: "treasury-wire-release",
                expectedScenarios: [scenePath],
                requiredPages: [stepDoc],
              },
            ],
          }),
        );
        expect(manualRun.suiteId).toBeNull();
        expect(manualRun.suiteBacked).toBeUndefined();

        const assertSuiteBackedGuards = async (
          runId: string,
          expectedSuiteId: string | null,
        ) => {
          const viewerList = S.BenchmarkHistorySchema.parse(
            await viewer.get(kb(kbId, "/benchmarks")),
          );
          const summary = viewerList.items.find((r) => r.id === runId);
          expect(summary).toBeDefined();
          expect(summary?.suiteId).toBe(expectedSuiteId);
          expect(summary?.suiteBacked).toBe(true);

          await viewer.go("GET", kb(kbId, `/benchmarks/${runId}`), 403);

          for (const restrictedProfile of ["read", "agent"] as const) {
            const mcpList = S.BenchmarkHistorySchema.parse(
              await api.mcpTool(
                "kb_benchmark_runs",
                { kbId },
                `?profile=${restrictedProfile}`,
              ),
            );
            expect(mcpList.items.some((r) => r.id === runId)).toBe(true);

            const mcpDenied = await api.mcp(
              "tools/call",
              {
                name: "kb_benchmark_runs",
                arguments: { kbId, runId },
              },
              `?profile=${restrictedProfile}`,
            );
            expect(mcpDenied.status).toBe(200);
            const deniedRes = asRecord(mcpDenied.json?.result);
            expect(deniedRes.isError).toBe(true);
            const deniedErr = JSON.parse(
              String(asRecord(asArray(deniedRes.content)[0]).text),
            ) as Rec;
            expect(deniedErr.status).toBe(403);
            expect(deniedErr.error).toBe("forbidden");
          }

          const mcpFull = S.BenchmarkRunSchema.parse(
            await api.mcpTool(
              "kb_benchmark_runs",
              { kbId, runId },
              "?profile=full",
            ),
          );
          expect(mcpFull.id).toBe(runId);
          expect(mcpFull.suiteId).toBe(expectedSuiteId);
          expect(mcpFull.suiteBacked).toBe(true);
        };

        await assertSuiteBackedGuards(suiteBenchId, suite.id);

        const viewerManualRest = S.BenchmarkRunSchema.parse(
          await viewer.get(kb(kbId, `/benchmarks/${manualRun.id}`)),
        );
        expect(viewerManualRest.id).toBe(manualRun.id);
        const adminManualReadMcp = S.BenchmarkRunSchema.parse(
          await api.mcpTool(
            "kb_benchmark_runs",
            { kbId, runId: manualRun.id },
            "?profile=read",
          ),
        );
        expect(adminManualReadMcp.id).toBe(manualRun.id);
        const viewerManualReadMcp = S.BenchmarkRunSchema.parse(
          await viewer.mcpTool(
            "kb_benchmark_runs",
            { kbId, runId: manualRun.id },
            "?profile=read",
          ),
        );
        expect(viewerManualReadMcp.id).toBe(manualRun.id);

        const deleted = await api.del(
          kb(kbId, `/eval-suites/${suite.id}`),
          200,
        );
        expect(deleted).toEqual({ deleted: true, suiteId: suite.id });

        const adminAfterDelete = S.BenchmarkRunSchema.parse(
          await api.get(kb(kbId, `/benchmarks/${suiteBenchId}`)),
        );
        expect(adminAfterDelete.suiteId).toBeNull();
        expect(adminAfterDelete.suiteBacked).toBe(true);

        await assertSuiteBackedGuards(suiteBenchId, null);

        const rerunAfterDelete = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: suiteBenchId,
            taskIds: [suiteTaskId],
            save: true,
          }),
        );
        expect(rerunAfterDelete.suiteId).toBeNull();
        expect(rerunAfterDelete.suiteBacked).toBe(true);
        await assertSuiteBackedGuards(rerunAfterDelete.id, null);

        const manualAfterDeleteMcp = S.BenchmarkRunSchema.parse(
          await api.mcpTool(
            "kb_benchmark_runs",
            { kbId, runId: manualRun.id },
            "?profile=read",
          ),
        );
        expect(manualAfterDeleteMcp.id).toBe(manualRun.id);
      },
    );

    test(
      "Wave 2 R2 regression (P1 #2 & P1 #3): compatibilityConstraints leakage guard and shared-prefix sibling routing",
      { timeout: 60_000 },
      async () => {
        const compatKbId = await mkKb(
          owner,
          "Wave2 R2 P1-2 Compat Leak KB",
          "hybrid",
          "en",
        );
        const approvalDoc = "docs/reversal-escalation-guide.md";
        await seed(
          owner,
          compatKbId,
          approvalDoc,
          mdDoc(
            "Reference",
            "Manual Reversal Escalation Guide",
            "High-value charge reversal escalation procedure.",
            "## Escalation Threshold\n\nReversals above five thousand dollars must record two independent reviewer signatures in the audit ledger.",
          ),
        );
        await owner.post(kb(compatKbId, "/pages/verify"), {
          page: approvalDoc,
        });

        const riskDomainPath = String(
          asRecord(
            (
              await owner.post(kb(compatKbId, "/domains"), {
                title: "Treasury Controls",
                owner: "Risk Ops",
                body: "## Boundary\n\nHigh-value charge reversals must follow escalation controls.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(compatKbId, "/pages/verify"), {
          page: riskDomainPath,
          publish: true,
        });

        const compatConstraint = "Refunds require dual approval";
        const compatScenePath = String(
          asRecord(
            (
              await owner.post(kb(compatKbId, "/scenarios"), {
                title: compatConstraint,
                domain: riskDomainPath,
                owner: "Risk Ops",
                body: "Disbursed charge reversals must enforce secondary authorization before releasing ledger holds.",
                steps: [
                  {
                    action: "Verify secondary authorization workflow",
                    page: approvalDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-dual-approval",
                    kind: "feature_flag",
                    key: "dual_approval_gate",
                    environments: ["prod-us"],
                    condition: compatConstraint,
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(compatKbId, "/pages/verify"), {
          page: compatScenePath,
          publish: true,
        });

        const compatGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(compatKbId, "/eval-suites/generate"), {
            name: "R2 P1-2 Compat Scrubbing Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        expect(compatGen.suite.leakageReport.passed).toBe(true);
        expect(
          compatGen.suite.leakageReport.findings.filter(
            (f) => f.severity === "error",
          ),
        ).toHaveLength(0);
        expect(compatGen.suite.benchmarkTasks).toHaveLength(1);
        const compatTask = compatGen.suite.benchmarkTasks[0]!;
        expect(compatTask.compatibilityConstraints).toContain(compatConstraint);
        expect(compatTask.title.toLowerCase()).not.toContain(
          compatConstraint.toLowerCase(),
        );
        expect(compatTask.query.toLowerCase()).not.toContain(
          compatConstraint.toLowerCase(),
        );

        const compatHeadSha = (
          await runtime.kbService.storageManager
            .getKbStorage(compatKbId)
            .getHeadSha()
        )?.trim();
        expect(compatHeadSha).toMatch(/^[0-9a-f]{40}$/iu);
        const nowIso = new Date().toISOString();
        const storedCompatLeakSuiteId = "suite_e2e_r2_compat_leak_01";
        await runtime.db.createEvalSuite(
          S.EvalSuiteSchema.parse({
            id: storedCompatLeakSuiteId,
            workspaceId: wsId,
            kbId: compatKbId,
            name: "Stored Compatibility Constraint Leakage Suite",
            kind: "benchmark",
            datasetVersion: "suite-v1-r2-compat-01",
            generatedFromRevisionSha: compatHeadSha!,
            routingCases: [],
            positiveCount: 0,
            abstentionCount: 0,
            benchmarkTasks: [
              {
                id: "task-compat-constraint-leak",
                title: "Reversal Authorization Review",
                query: `Confirm how ${compatConstraint} applies to high-value reversals.`,
                compatibilityConstraints: [compatConstraint],
              },
            ],
            leakageReport: {
              checkedTasks: 1,
              passed: true,
              findings: [],
            },
            provenance: {
              generatorVersion: "eval-gen-v1",
              generatedFromRevisionSha: compatHeadSha!,
              generatedAt: nowIso,
              sourceScenarioCount: 1,
              sourcePageCount: 1,
              llmEnriched: false,
              generationMode: "deterministic",
              benchmarkScopeLabel: "context-and-planning",
            },
            createdBy: "e2e-test",
            createdAt: nowIso,
          }),
        );

        const compatLeakRes = await api.post(
          kb(compatKbId, `/eval-suites/${storedCompatLeakSuiteId}/run`),
          { executionMode: "deterministic-sim" },
          400,
        );
        const compatLeakErr = asRecord(compatLeakRes.error);
        expect(compatLeakErr.code).toBe("bad_request");
        const compatFindings = recs(asRecord(compatLeakErr.details).findings);
        expect(
          compatFindings.some(
            (f) =>
              f.taskId === "task-compat-constraint-leak" &&
              f.field === "query" &&
              f.severity === "error" &&
              f.leakedToken === compatConstraint &&
              String(f.message).includes("compatibilityConstraints"),
          ),
        ).toBe(true);

        const prefixKbId = await mkKb(
          owner,
          "Wave2 R2 P1-3 Shared Prefix KB",
          "hybrid",
          "en",
        );
        const sharedStepDoc = "docs/payments-shared-ledger.md";
        await seed(
          owner,
          prefixKbId,
          sharedStepDoc,
          mdDoc(
            "Reference",
            "Shared Payments Ledger Spec",
            "Common ledger posting step shared by sibling payment workflows.",
            "## Ledger Posting\n\nAll payment movements write an immutable double-entry ledger record before external settlement.",
          ),
        );
        await owner.post(kb(prefixKbId, "/pages/verify"), {
          page: sharedStepDoc,
        });

        const paymentsDomainPath = String(
          asRecord(
            (
              await owner.post(kb(prefixKbId, "/domains"), {
                title: "Payments",
                owner: "Payments Core",
                body: "## Boundary\n\nPayments operations maintain balanced double-entry accounting.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(prefixKbId, "/pages/verify"), {
          page: paymentsDomainPath,
          publish: true,
        });

        const sharedSteps = [
          {
            action: "Verify immutable payments ledger entry",
            page: sharedStepDoc,
            kind: "api" as const,
          },
        ];
        const paymentsRefundsPath = String(
          asRecord(
            (
              await owner.post(kb(prefixKbId, "/scenarios"), {
                title: "Payments Refunds",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                body: "Process customer card reversals through the payments ledger.",
                steps: sharedSteps,
              })
            ).page,
          ).path,
        );
        const paymentsPayoutsPath = String(
          asRecord(
            (
              await owner.post(kb(prefixKbId, "/scenarios"), {
                title: "Payments Payouts",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                body: "Process merchant bank disbursements through the payments ledger.",
                steps: sharedSteps,
              })
            ).page,
          ).path,
        );
        await owner.post(kb(prefixKbId, "/pages/verify"), {
          page: paymentsRefundsPath,
          publish: true,
        });
        await owner.post(kb(prefixKbId, "/pages/verify"), {
          page: paymentsPayoutsPath,
          publish: true,
        });

        const prefixGen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(prefixKbId, "/eval-suites/generate"), {
            name: "R2 P1-3 Shared Prefix Sibling Suite",
            kind: "routing",
            includeAbstentions: false,
            save: true,
          }),
        );
        expect(prefixGen.suite.positiveCount).toBe(2);
        expect(prefixGen.suite.routingCases).toHaveLength(2);
        for (const rc of prefixGen.suite.routingCases) {
          expect(rc.strictLevels).toBe(true);
        }
        expect(
          new Set(prefixGen.suite.routingCases.flatMap((c) => c.expected)),
        ).toEqual(new Set([paymentsRefundsPath, paymentsPayoutsPath]));

        const prefixRun = S.EvalSuiteRunResponseSchema.parse(
          await api.post(
            kb(prefixKbId, `/eval-suites/${prefixGen.suite.id}/run`),
            { kind: "routing", save: false },
          ),
        );
        const routing = prefixRun.routingRun!;
        expect(routing.scores.total).toBe(2);
        expect(routing.scores.passed).toBe(2);
        expect(routing.scores.precision).toBe(1);
        expect(routing.scores.recall).toBe(1);
        expect(routing.scores.f1).toBe(1);
        expect(routing.scores.levels?.scenario.precision).toBe(1);
        expect(routing.scores.levels?.scenario.recall).toBe(1);
        expect(routing.scores.levels?.scenario.f1).toBe(1);
        expect(routing.scores.levels?.domain.precision).toBe(1);
        expect(routing.scores.levels?.domain.recall).toBe(1);
        expect(routing.scores.levels?.domain.f1).toBe(1);
        for (const rc of routing.cases) {
          expect(rc.outcome).toBe("pass");
          expect(rc.actual).toHaveLength(1);
          expect(rc.actual).toEqual(rc.expected);
          expect(rc.levelPass?.scenario).toBe(true);
          expect(rc.levelPass?.domain).toBe(true);
        }
      },
    );

    test(
      "Wave 2 R2 regression (P1 #4 & P2 #5): 300-token budget refuses omitted page sections and MFA substring in enable_mfa_rollout",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R2 P1-4 Tight Token Honesty KB",
          "hybrid",
          "en",
        );
        const targetDoc = "docs/step-up-challenge-policy.md";
        await seed(
          owner,
          kbId,
          targetDoc,
          mdDoc(
            "Reference",
            "Step-Up Challenge Policy",
            "Challenge verification rules for privileged actions.",
            "## Challenge Enforcement\n\nPrivileged session elevation requires standalone MFA confirmation with a hardware key or time-based one-time password before token issuance.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: targetDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Access Security",
                owner: "Security Core",
                body: "## Boundary\n\nPrivileged operations require verified session elevation checks.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const rolloutNarrative = Array.from(
          { length: 12 },
          (_, idx) =>
            `Rollout checkpoint ${idx + 1} validates enable_mfa_rollout cohort telemetry, canary latency distributions, progressive tenant onboarding ratios, and session audit logs across regional gateway clusters.`,
        ).join(" ");

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Staged Rollout Access Policy",
                domain: domainPath,
                owner: "Security Core",
                aliases: ["staged-rollout-access"],
                body: `## Progressive Rollout\n\n${rolloutNarrative}`,
                steps: [
                  {
                    action: "Verify step-up policy",
                    page: targetDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-rollout-gate",
                    kind: "feature_flag",
                    key: "enable_mfa_rollout",
                    environments: ["prod-us"],
                    condition:
                      "Gradually activate progressive tenant rollout across production cohorts while monitoring canary gateway telemetry windows and regional audit logs",
                    defaultValue: "true",
                  },
                  {
                    id: "ctrl-strict-factor",
                    kind: "feature_flag",
                    key: "MFA",
                    environments: ["prod-us"],
                    condition:
                      "Require hardware or TOTP factor verification before elevating session privileges",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const tightPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: 300,
            trust: "current",
          }),
        );
        expect(tightPack.budget.maxTokens).toBe(300);
        expect(tightPack.budget.truncated).toBe(true);
        expect(tightPack.packedMarkdown).toContain(targetDoc);
        const omittedTargetEntry = tightPack.matchedPages.find(
          (p) => p.page === targetDoc,
        );
        expect(omittedTargetEntry).toBeDefined();
        expect(omittedTargetEntry?.sections).toEqual([]);
        expect(tightPack.packedMarkdown.toLowerCase()).toContain(
          "enable_mfa_rollout",
        );
        expect(
          /(?:^|[^a-z0-9_])mfa(?:$|[^a-z0-9_])/iu.test(
            tightPack.packedMarkdown,
          ),
        ).toBe(false);

        const honestyTask: S.BenchmarkTaskSpec = {
          id: "task-r2-p1-4-honesty",
          title: "Staged Rollout Challenge Verification",
          query: "staged-rollout-access",
          expectedScenarios: [scenePath],
          requiredPages: [targetDoc],
          requiredControls: ["MFA"],
        };

        await api.post(
          kb(kbId, "/benchmarks/run"),
          {
            name: "R2 P2-5 Below Min Budget",
            datasetVersion: "ds-r2-p2-5-bad",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 199,
            save: false,
            tasks: [honestyTask],
          },
          400,
        );

        const tightBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R2 P1-4 Tight 300 Token Benchmark",
            datasetVersion: "ds-r2-p1-4-300",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 300,
            save: true,
            tasks: [honestyTask],
          }),
        );
        expect(tightBench.maxTokens).toBe(300);
        const fetchedTight = S.BenchmarkRunSchema.parse(
          await api.get(kb(kbId, `/benchmarks/${tightBench.id}`)),
        );
        expect(fetchedTight.maxTokens).toBe(300);
        const tightList = S.BenchmarkHistorySchema.parse(
          await api.get(kb(kbId, "/benchmarks")),
        );
        expect(
          tightList.items.find((r) => r.id === tightBench.id)?.maxTokens,
        ).toBe(300);

        const tightArm = tightBench.tasks[0]!.arms[0]!;
        expect(tightArm.passed).toBe(false);
        const tightRoute = tightArm.trace.find((e) => e.stage === "route")!;
        const tightRetrieve = tightArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        const tightVerify = tightArm.trace.find((e) => e.stage === "verify")!;
        expect(tightRoute.ok).toBe(true);
        expect(tightRetrieve.ok).toBe(false);
        expect(tightRetrieve.actual ?? "").not.toContain(targetDoc);
        expect(tightVerify.ok).toBe(false);
        expect(tightVerify.actual ?? "").not.toContain("MFA");

        const fullBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R2 P1-4 Full Budget Benchmark",
            datasetVersion: "ds-r2-p1-4-full",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [honestyTask],
          }),
        );
        const fullArm = fullBench.tasks[0]!.arms[0]!;
        expect(fullArm.passed).toBe(true);
        expect(fullArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        expect(fullArm.trace.find((e) => e.stage === "verify")?.ok).toBe(true);

        const suite300Gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "R2 P2-5 300-Token Eval Suite",
            kind: "benchmark",
            maxTokens: 300,
            runImmediately: true,
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
          }),
        );
        expect(suite300Gen.run?.benchmarkRun?.maxTokens).toBe(300);

        const suite300Run = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${suite300Gen.suite.id}/run`), {
            kind: "benchmark",
            maxTokens: 300,
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: false,
          }),
        );
        expect(suite300Run.benchmarkRun?.maxTokens).toBe(300);
      },
    );

    test(
      "Wave 2 R2 regression (P2 #6): automatic rerun detects scenario-only control edits via sourceScenarioPath",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R2 P2-6 SourceScenarioPath Rerun KB",
          "hybrid",
          "en",
        );
        const taxDoc = "docs/invoice-tax-rules.md";
        const renewalDoc = "docs/subscription-renewal-rules.md";
        await seed(
          owner,
          kbId,
          taxDoc,
          mdDoc(
            "Reference",
            "Invoice Tax Rounding Spec",
            "Jurisdiction tax rounding rules.",
            "## Tax Rounding\n\nCalculated invoice tax totals round half-up to two decimal places per jurisdiction.",
          ),
        );
        await seed(
          owner,
          kbId,
          renewalDoc,
          mdDoc(
            "Reference",
            "Subscription Renewal Grace Spec",
            "Subscription grace period rules.",
            "## Renewal Grace\n\nFailed subscription renewals enter a seven-day grace window before service suspension.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: taxDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: renewalDoc });

        const billingDomainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Billing Operations",
                owner: "Billing Platform",
                body: "## Boundary\n\nBilling workflows enforce auditable tax and renewal calculations.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: billingDomainPath,
          publish: true,
        });

        const taxScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Invoice Tax Calculation",
                domain: billingDomainPath,
                owner: "Billing Platform",
                body: "Calculate jurisdiction invoice taxes with auditable rounding rules.",
                steps: [
                  {
                    action: "Check invoice tax rounding specification",
                    page: taxDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-tax-v1",
                    kind: "feature_flag",
                    key: "tax_engine_v1",
                    environments: ["prod-eu"],
                    condition:
                      "Enable jurisdiction rounding policy for EU invoices",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        const renewalScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Subscription Renewal Billing",
                domain: billingDomainPath,
                owner: "Billing Platform",
                body: "Manage failed subscription renewal retries and grace windows.",
                steps: [
                  {
                    action: "Check subscription renewal grace specification",
                    page: renewalDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-renewal-v1",
                    kind: "feature_flag",
                    key: "renewal_grace_v1",
                    environments: ["prod-eu"],
                    condition:
                      "Hold service access active during seven day payment retry",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: taxScenePath,
          publish: true,
        });
        await owner.post(kb(kbId, "/pages/verify"), {
          page: renewalScenePath,
          publish: true,
        });

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "R2 P2-6 Arm-Neutral Benchmark Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        expect(gen.suite.benchmarkTasks).toHaveLength(2);
        for (const task of gen.suite.benchmarkTasks) {
          expect(task.scenario).toBeUndefined();
          expect(task.chain).toBeUndefined();
          expect(task.expectedScenarios).toBeUndefined();
          expect(task.expectedDomains).toBeUndefined();
          expect(typeof task.sourceScenarioPath).toBe("string");
          expect(task.title).not.toContain(task.sourceScenarioPath!);
          expect(task.query).not.toContain(task.sourceScenarioPath!);
        }
        const taxTask = gen.suite.benchmarkTasks.find(
          (t) => t.sourceScenarioPath === taxScenePath,
        )!;
        const renewalTask = gen.suite.benchmarkTasks.find(
          (t) => t.sourceScenarioPath === renewalScenePath,
        )!;
        expect(taxTask).toBeDefined();
        expect(renewalTask).toBeDefined();

        const initialRunRes = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${gen.suite.id}/run`), {
            kind: "benchmark",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
          }),
        );
        const parentRun = initialRunRes.benchmarkRun!;
        expect(parentRun.totalTasks).toBe(2);
        for (const tr of parentRun.tasks) {
          expect(tr.arms.find((a) => a.arm === "scenario-kb")?.passed).toBe(
            true,
          );
        }

        const kbStorage = runtime.kbService.storageManager.getKbStorage(kbId);
        const headBeforeEdit = (await kbStorage.getHeadSha())!.trim();

        const noChangeRes = await api.post(
          kb(kbId, "/benchmarks/rerun"),
          { parentRunId: parentRun.id },
          400,
        );
        expect(asRecord(noChangeRes.error).code).toBe("bad_request");

        const currentTaxPage = asRecord(
          (await owner.getPage(kbId, taxScenePath)).page,
        );
        const taxEditProposal = asRecord(
          (
            await owner.post(kb(kbId, "/scenarios"), {
              path: taxScenePath,
              expectedVersionHash: String(currentTaxPage.versionHash),
              title: "Invoice Tax Calculation",
              domain: billingDomainPath,
              owner: "Billing Platform",
              body: "Calculate jurisdiction invoice taxes with auditable rounding rules.",
              steps: [
                {
                  action: "Check invoice tax rounding specification",
                  page: taxDoc,
                  kind: "api",
                },
              ],
              controls: [
                {
                  id: "ctrl-tax-v2",
                  kind: "feature_flag",
                  key: "tax_engine_v2",
                  environments: ["prod-eu"],
                  condition:
                    "Enable jurisdiction rounding policy for EU invoices",
                  defaultValue: "false",
                },
              ],
            })
          ).proposal,
        );
        await owner.post(
          kb(kbId, `/proposals/${String(taxEditProposal.id)}/approve`),
          {},
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: taxScenePath,
        });

        const headAfterEdit = (await kbStorage.getHeadSha())!.trim();
        expect(headAfterEdit).not.toBe(headBeforeEdit);
        const diffProc = Bun.spawnSync(
          [
            "git",
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-only",
            headBeforeEdit,
            headAfterEdit,
          ],
          { cwd: kbStorage.rootDir, stdout: "pipe", stderr: "pipe" },
        );
        expect(diffProc.exitCode).toBe(0);
        const changedFiles = new TextDecoder()
          .decode(diffProc.stdout)
          .split(/\r?\n/u)
          .map((l) => l.trim())
          .filter(Boolean);
        expect(changedFiles.filter((f) => f !== "log.md")).toEqual([
          taxScenePath,
        ]);
        expect(changedFiles).not.toContain(taxDoc);
        expect(changedFiles).not.toContain(renewalDoc);
        expect(changedFiles).not.toContain(renewalScenePath);

        const autoRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: parentRun.id,
            save: true,
          }),
        );
        expect(autoRerun.parentRunId).toBe(parentRun.id);
        expect(autoRerun.suiteId).toBe(gen.suite.id);
        expect(autoRerun.suiteBacked).toBe(true);
        expect(autoRerun.rerunTaskCount).toBe(1);

        const rerunTax = autoRerun.tasks.find((t) => t.taskId === taxTask.id)!;
        const rerunRenewal = autoRerun.tasks.find(
          (t) => t.taskId === renewalTask.id,
        )!;
        expect(rerunTax.reusedFromParent).toBe(false);
        expect(rerunTax.arms.find((a) => a.arm === "scenario-kb")?.passed).toBe(
          false,
        );
        expect(
          rerunTax.arms
            .find((a) => a.arm === "scenario-kb")
            ?.trace.find((e) => e.stage === "verify")?.ok,
        ).toBe(false);

        expect(rerunRenewal.reusedFromParent).toBe(true);
        expect(
          rerunRenewal.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(true);
      },
    );

    test(
      "Wave 2 R3 regression (P1 #1): sibling control-condition routing collision avoided via production router",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R3 P1-1 Control Collision KB",
          "hybrid",
          "en",
        );
        const refundDoc = "docs/payments-refunds-ledger.md";
        const payoutDoc = "docs/payments-payouts-ledger.md";
        await seed(
          owner,
          kbId,
          refundDoc,
          mdDoc(
            "Reference",
            "Card Reversal Settlement Spec",
            "Customer card reversal ledger rules.",
            "## Reversal Ledger\n\nCustomer card reversals post offsetting entries before issuer settlement.",
          ),
        );
        await seed(
          owner,
          kbId,
          payoutDoc,
          mdDoc(
            "Reference",
            "Merchant Disbursement Spec",
            "Merchant bank transfer disbursement rules.",
            "## Disbursement Batch\n\nMerchant disbursements require cleared settlement balances prior to wire release.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: refundDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: payoutDoc });

        const paymentsDomainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Payments",
                owner: "Payments Core",
                body: "## Boundary\n\nPayments operations maintain balanced double-entry accounting.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: paymentsDomainPath,
          publish: true,
        });

        const refundsScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Payments Refunds",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                body: "Reverse settled customer card captures through the dispute ledger.",
                steps: [
                  {
                    action: "Audit card reversal settlement ledger",
                    page: refundDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        const payoutsScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Payments Payouts",
                domain: paymentsDomainPath,
                owner: "Payments Core",
                body: "Release merchant bank disbursements after clearing settlement checks.",
                steps: [
                  {
                    action: "Release merchant bank transfer batch",
                    page: payoutDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-payout-hold",
                    kind: "feature_flag",
                    key: "payout_hold_gate",
                    environments: ["prod"],
                    condition: "Block payouts for pending refunds.",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: refundsScenePath,
          publish: true,
        });
        await owner.post(kb(kbId, "/pages/verify"), {
          page: payoutsScenePath,
          publish: true,
        });

        const collisionProbe = S.EvaluationRunSchema.parse(
          await api.post(kb(kbId, "/scenarios/evaluate"), {
            name: "R3 P1-1 Naive Refunds Collision Probe",
            save: false,
            cases: [
              {
                query: "Refunds",
                expected: [refundsScenePath],
              },
            ],
          }),
        );
        expect(new Set(collisionProbe.cases[0]?.actual ?? [])).toEqual(
          new Set([refundsScenePath, payoutsScenePath]),
        );

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "R3 P1-1 Control Collision Routing Suite",
            kind: "routing",
            includeAbstentions: false,
            save: true,
          }),
        );
        expect(gen.suite.positiveCount).toBe(2);
        expect(gen.suite.routingCases).toHaveLength(2);
        for (const rc of gen.suite.routingCases) {
          expect(rc.strictLevels).toBe(true);
        }
        expect(
          new Set(gen.suite.routingCases.flatMap((c) => c.expected)),
        ).toEqual(new Set([refundsScenePath, payoutsScenePath]));

        const run = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${gen.suite.id}/run`), {
            kind: "routing",
            save: false,
          }),
        );
        const routing = run.routingRun!;
        expect(routing.scores.total).toBe(2);
        expect(routing.scores.passed).toBe(2);
        expect(routing.scores.precision).toBe(1);
        expect(routing.scores.recall).toBe(1);
        expect(routing.scores.f1).toBe(1);
        expect(routing.scores.levels?.scenario.precision).toBe(1);
        expect(routing.scores.levels?.scenario.recall).toBe(1);
        expect(routing.scores.levels?.scenario.f1).toBe(1);
        expect(routing.scores.levels?.domain.precision).toBe(1);
        expect(routing.scores.levels?.domain.recall).toBe(1);
        expect(routing.scores.levels?.domain.f1).toBe(1);
        for (const rc of routing.cases) {
          expect(rc.outcome).toBe("pass");
          expect(rc.actual).toHaveLength(1);
          expect(rc.actual).toEqual(rc.expected);
          expect(rc.levelPass?.scenario).toBe(true);
          expect(rc.levelPass?.domain).toBe(true);
        }
      },
    );

    test(
      "Wave 2 R3 regression (P1 #2): heading-only truncated page citation not credited in scenario-kb or rag",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R3 P1-2 Truncated Citation KB",
          "hybrid",
          "en",
        );
        const limitsDoc = "docs/limits.md";
        const limitsBodyFact = "HTTP-429-RETRY-AFTER-ENFORCEMENT";
        await seed(
          owner,
          kbId,
          limitsDoc,
          [
            "---",
            "type: Reference",
            "title: Gateway Limits Spec",
            "status: stable",
            "---",
            "",
            "## Limits",
            "",
            "### Per-Tenant Burst Quota Allocation And Write Throttling Boundaries Across Regional Edge Clusters",
            "",
            "### Concurrent Stream Caps, Retry-After Backoff Windows, And Circuit Breaker Thresholds",
            "",
            `Tenant API requests exceeding 120 writes per minute are rejected with ${limitsBodyFact} headers.`,
            "",
          ].join("\n"),
        );

        const overviewDoc = "docs/limits-overview.md";
        const overviewBody = Array.from(
          { length: 3 },
          (_, secIdx) =>
            `## Gateway Quota Limits Overview ${secIdx + 1}\n\n${Array.from(
              { length: 4 },
              (__, idx) =>
                `Gateway quota limits overview section ${secIdx + 1} entry ${idx + 1} summarizes gateway quota limits capacity planning, burst telemetry alerts, and regional ingress shaping across clusters.`,
            ).join(" ")}`,
        ).join("\n\n");
        await seed(
          owner,
          kbId,
          overviewDoc,
          mdDoc(
            "Reference",
            "Gateway Quota Limits Overview",
            "Gateway quota limits planning overview.",
            overviewBody,
          ),
        );

        const stubDoc = "docs/limits-stub.md";
        await seed(
          owner,
          kbId,
          stubDoc,
          [
            "---",
            "type: Reference",
            "title: Truncated Limits Stub",
            "status: stable",
            "---",
            "",
            "## Limits",
            "",
            "… [truncated]",
            "",
          ].join("\n"),
        );

        await owner.post(kb(kbId, "/pages/verify"), { page: limitsDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: overviewDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: stubDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Gateway Governance",
                owner: "Edge Platform",
                body: "## Boundary\n\nGateway limits protect cluster capacity.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Gateway Quota Enforcement",
                domain: domainPath,
                owner: "Edge Platform",
                aliases: ["gateway-quota-limits"],
                body: "Apply tenant rate limits on gateway ingress.",
                steps: [
                  {
                    action: "Check gateway limits",
                    page: limitsDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const tightBudget = 356;
        const tightPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: tightBudget,
            trust: "current",
          }),
        );
        expect(tightPack.budget.truncated).toBe(true);
        const packedLimits = tightPack.matchedPages.find(
          (p) => p.page === limitsDoc,
        );
        expect(packedLimits).toBeDefined();
        expect(packedLimits!.sections.length).toBeGreaterThan(0);
        const limitsCit = tightPack.citations.find((c) => c.page === limitsDoc);
        expect(limitsCit).toBeDefined();
        expect(limitsCit!.excerpt ?? "").toContain("## Limits");
        expect(limitsCit!.excerpt ?? "").toMatch(
          /(?:\.\.\.|…)\s*\[truncated\]/iu,
        );
        expect(limitsCit!.excerpt ?? "").not.toContain(limitsBodyFact);

        const stubSearch = await api.post("/api/v1/search", {
          kbId,
          query: "Truncated Limits Stub",
          mode: "bm25",
          expandHops: 0,
          trust: "current",
        });
        const stubHit = recs(stubSearch.results).find(
          (r) => r.page === stubDoc,
        );
        expect(stubHit).toBeDefined();
        expect(String(stubHit!.content ?? "")).toMatch(
          /(?:\.\.\.|…)\s*\[truncated\]/iu,
        );

        const limitsTask: S.BenchmarkTaskSpec = {
          id: "task-r3-p1-2-limits",
          title: "Gateway Limits Truncation Honesty",
          query: "Gateway Quota Limits",
          expectedScenarios: [scenePath],
          requiredPages: [limitsDoc],
        };
        const stubRagTask: S.BenchmarkTaskSpec = {
          id: "task-r3-p1-2-rag-stub",
          title: "RAG Truncation Marker Stub",
          query: "Truncated Limits Stub",
          requiredPages: [stubDoc],
        };

        const tightBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R3 P1-2 Tight Truncation Benchmark",
            datasetVersion: "ds-r3-p1-2-tight",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb", "rag"],
            executionMode: "deterministic-sim",
            maxTokens: tightBudget,
            save: false,
            tasks: [limitsTask, stubRagTask],
          }),
        );

        const tightLimitsRes = tightBench.tasks.find(
          (t) => t.taskId === "task-r3-p1-2-limits",
        )!;
        const tightSceneArm = tightLimitsRes.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        const tightRagArm = tightLimitsRes.arms.find((a) => a.arm === "rag")!;
        expect(tightSceneArm.passed).toBe(false);
        expect(tightSceneArm.trace.find((e) => e.stage === "route")?.ok).toBe(
          true,
        );
        const tightSceneRetrieve = tightSceneArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(tightSceneRetrieve.ok).toBe(false);
        expect(tightSceneRetrieve.actual ?? "").not.toContain(limitsDoc);

        expect(tightRagArm.passed).toBe(false);
        const tightRagRetrieve = tightRagArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(tightRagRetrieve.ok).toBe(false);
        expect(tightRagRetrieve.actual ?? "").not.toContain(limitsDoc);

        const stubRagArm = tightBench.tasks
          .find((t) => t.taskId === "task-r3-p1-2-rag-stub")!
          .arms.find((a) => a.arm === "rag")!;
        expect(stubRagArm.passed).toBe(false);
        const stubRagRetrieve = stubRagArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(stubRagRetrieve.ok).toBe(false);
        expect(stubRagRetrieve.actual ?? "").not.toContain(stubDoc);

        const fullBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R3 P1-2 Full Budget Benchmark",
            datasetVersion: "ds-r3-p1-2-full",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb", "rag"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [limitsTask],
          }),
        );
        const fullLimitsRes = fullBench.tasks[0]!;
        expect(
          fullLimitsRes.arms
            .find((a) => a.arm === "scenario-kb")
            ?.trace.find((e) => e.stage === "retrieve")?.ok,
        ).toBe(true);
        expect(
          fullLimitsRes.arms
            .find((a) => a.arm === "rag")
            ?.trace.find((e) => e.stage === "retrieve")?.ok,
        ).toBe(true);
      },
    );

    test(
      "Wave 2 R3 regression (P1 #3): exact normalized page path matching rejects archive/docs/policy.md for docs/policy.md",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R3 P1-3 Exact Page Path KB",
          "hybrid",
          "en",
        );
        const archivedDoc = "archive/docs/policy.md";
        await seed(
          owner,
          kbId,
          archivedDoc,
          mdDoc(
            "Reference",
            "Archived Retention Policy",
            "Legacy data retention rules.",
            "## Retention Schedule\n\nArchived audit logs are retained in cold storage for seven years.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: archivedDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Compliance Archive",
                owner: "Compliance Core",
                body: "## Boundary\n\nCompliance workflows enforce exact policy document provenance.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Retention Policy Check",
                domain: domainPath,
                owner: "Compliance Core",
                aliases: ["Archived Retention Policy"],
                body: "Inspect retention schedules before pruning audit storage.",
                steps: [
                  {
                    action: "Review archived retention policy",
                    page: archivedDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const bench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R3 P1-3 Exact Page Path Benchmark",
            datasetVersion: "ds-r3-p1-3",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb", "rag"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [
              {
                id: "task-suffix-mismatch",
                title: "Require docs/policy.md exact path",
                query: "Archived Retention Policy",
                expectedScenarios: [scenePath],
                requiredPages: ["docs/policy.md"],
              },
              {
                id: "task-exact-normalized-match",
                title: "Require normalized archive/docs/policy.md",
                query: "Archived Retention Policy",
                expectedScenarios: [scenePath],
                requiredPages: ["./archive/docs/policy.md"],
              },
            ],
          }),
        );

        const mismatchTask = bench.tasks.find(
          (t) => t.taskId === "task-suffix-mismatch",
        )!;
        const mismatchScene = mismatchTask.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        const mismatchRag = mismatchTask.arms.find((a) => a.arm === "rag")!;
        expect(mismatchScene.passed).toBe(false);
        expect(mismatchScene.trace.find((e) => e.stage === "route")?.ok).toBe(
          true,
        );
        const mismatchSceneRetrieve = mismatchScene.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(mismatchSceneRetrieve.ok).toBe(false);
        expect(mismatchSceneRetrieve.actual ?? "").not.toContain(
          "docs/policy.md",
        );
        expect(mismatchScene.firstDivergence?.rootCause).toBe(
          "missing_knowledge",
        );

        expect(mismatchRag.passed).toBe(false);
        const mismatchRagRetrieve = mismatchRag.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(mismatchRagRetrieve.ok).toBe(false);
        expect(mismatchRagRetrieve.actual ?? "").not.toContain(
          "docs/policy.md",
        );
        expect(mismatchRag.firstDivergence?.rootCause).toBe(
          "missing_knowledge",
        );

        const exactTask = bench.tasks.find(
          (t) => t.taskId === "task-exact-normalized-match",
        )!;
        const exactScene = exactTask.arms.find((a) => a.arm === "scenario-kb")!;
        const exactRag = exactTask.arms.find((a) => a.arm === "rag")!;
        expect(exactScene.passed).toBe(true);
        expect(exactScene.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        expect(exactRag.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
      },
    );

    test(
      "Wave 2 R3 regression (P1 #4): inactive [INACTIVE:prod] control not credited for production task",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R3 P1-4 Inactive Control KB",
          "hybrid",
          "en",
        );
        const canaryDoc = "docs/canary-rollout-guide.md";
        await seed(
          owner,
          kbId,
          canaryDoc,
          mdDoc(
            "Reference",
            "Canary Rollout Guide",
            "Staging canary verification guidelines.",
            "## Canary Steps\n\nSynthetic checkout probes run prior to production promotion.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: canaryDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Release Operations",
                owner: "Release Engineering",
                body: "## Boundary\n\nRelease controls only apply inside their declared environments.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Checkout Canary Rollout",
                domain: domainPath,
                owner: "Release Engineering",
                aliases: ["checkout-canary-rollout"],
                body: "Manage gradual checkout deployment checks across release stages.",
                steps: [
                  {
                    action: "Review canary rollout guide",
                    page: canaryDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-stage-only",
                    kind: "feature_flag",
                    key: "flag_stage_only_gate",
                    environments: ["staging"],
                    condition:
                      "Enable synthetic checkout verification gate in staging",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const prodPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            environment: "prod",
            trust: "current",
          }),
        );
        expect(prodPack.packedMarkdown).toContain(
          "[INACTIVE:prod] flag_stage_only_gate",
        );

        const bench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R3 P1-4 Inactive Control Benchmark",
            datasetVersion: "ds-r3-p1-4",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [
              {
                id: "task-prod-inactive-control",
                title: "Production checkout control check",
                query: "checkout-canary-rollout",
                environment: "prod",
                expectedScenarios: [scenePath],
                requiredPages: [canaryDoc],
                requiredControls: ["flag_stage_only_gate"],
              },
              {
                id: "task-staging-active-control",
                title: "Staging checkout control check",
                query: "checkout-canary-rollout",
                environment: "staging",
                expectedScenarios: [scenePath],
                requiredPages: [canaryDoc],
                requiredControls: ["flag_stage_only_gate"],
              },
            ],
          }),
        );

        const prodArm = bench.tasks
          .find((t) => t.taskId === "task-prod-inactive-control")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(prodArm.passed).toBe(false);
        expect(prodArm.trace.find((e) => e.stage === "route")?.ok).toBe(true);
        expect(prodArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        const prodVerify = prodArm.trace.find((e) => e.stage === "verify")!;
        expect(prodVerify.ok).toBe(false);
        expect(prodVerify.actual ?? "").not.toContain("flag_stage_only_gate");

        const stagingArm = bench.tasks
          .find((t) => t.taskId === "task-staging-active-control")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(stagingArm.passed).toBe(true);
        const stagingVerify = stagingArm.trace.find(
          (e) => e.stage === "verify",
        )!;
        expect(stagingVerify.ok).toBe(true);
        expect(stagingVerify.actual ?? "").toContain("flag_stage_only_gate");
      },
    );

    test(
      "Wave 2 R3 regression (P2 #1): partial explicit rerun preserves pending scenario change via per-task evaluatedRevision",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R3 P2-1 Per-Task EvaluatedRevision KB",
          "hybrid",
          "en",
        );
        const reserveDoc = "docs/order-reservation.md";
        const dispatchDoc = "docs/order-dispatch.md";
        await seed(
          owner,
          kbId,
          reserveDoc,
          mdDoc(
            "Reference",
            "Inventory Reservation Spec",
            "Checkout stock reservation rules.",
            "## Reservation Lock\n\nCheckout acquires a fifteen-minute inventory reservation lock before capture.",
          ),
        );
        await seed(
          owner,
          kbId,
          dispatchDoc,
          mdDoc(
            "Reference",
            "Warehouse Dispatch Spec",
            "Carrier dispatch batching rules.",
            "## Dispatch Batch\n\nPaid orders enter hourly warehouse carrier label batching.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: reserveDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: dispatchDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Order Fulfillment",
                owner: "Fulfillment Platform",
                body: "## Boundary\n\nFulfillment coordinates stock reservations and warehouse dispatch.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const sceneAPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Inventory Reservation",
                domain: domainPath,
                owner: "Fulfillment Platform",
                body: "Reserve available stock during checkout payment authorization.",
                steps: [
                  {
                    action: "Check inventory reservation specification",
                    page: reserveDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-reserve-v1",
                    kind: "feature_flag",
                    key: "reserve_lock_v1",
                    environments: ["prod"],
                    condition: "Hold stock reservation lock during checkout",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        const sceneBPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Warehouse Dispatch",
                domain: domainPath,
                owner: "Fulfillment Platform",
                body: "Batch carrier label generation for confirmed fulfillment orders.",
                steps: [
                  {
                    action: "Check warehouse dispatch specification",
                    page: dispatchDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-dispatch-v1",
                    kind: "feature_flag",
                    key: "dispatch_batch_v1",
                    environments: ["prod"],
                    condition: "Batch carrier labels for ready orders",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: sceneAPath,
          publish: true,
        });
        await owner.post(kb(kbId, "/pages/verify"), {
          page: sceneBPath,
          publish: true,
        });

        const gen = S.GenerateEvalSuiteResponseSchema.parse(
          await api.post(kb(kbId, "/eval-suites/generate"), {
            name: "R3 P2-1 Per-Task Revision Suite",
            kind: "benchmark",
            save: true,
          }),
        );
        expect(gen.suite.benchmarkTasks).toHaveLength(2);
        const taskA = gen.suite.benchmarkTasks.find(
          (t) => t.sourceScenarioPath === sceneAPath,
        )!;
        const taskB = gen.suite.benchmarkTasks.find(
          (t) => t.sourceScenarioPath === sceneBPath,
        )!;
        expect(taskA).toBeDefined();
        expect(taskB).toBeDefined();

        const initialRunRes = S.EvalSuiteRunResponseSchema.parse(
          await api.post(kb(kbId, `/eval-suites/${gen.suite.id}/run`), {
            kind: "benchmark",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            save: true,
          }),
        );
        const runR1 = initialRunRes.benchmarkRun!;
        const revR1 = runR1.revision!;
        expect(revR1).toBeTruthy();
        for (const tr of runR1.tasks) {
          expect(tr.evaluatedRevision).toBe(revR1);
          expect(tr.arms.find((a) => a.arm === "scenario-kb")?.passed).toBe(
            true,
          );
        }

        const currentSceneA = asRecord(
          (await owner.getPage(kbId, sceneAPath)).page,
        );
        const editProposal = asRecord(
          (
            await owner.post(kb(kbId, "/scenarios"), {
              path: sceneAPath,
              expectedVersionHash: String(currentSceneA.versionHash),
              title: "Inventory Reservation",
              domain: domainPath,
              owner: "Fulfillment Platform",
              body: "Reserve available stock during checkout payment authorization.",
              steps: [
                {
                  action: "Check inventory reservation specification",
                  page: reserveDoc,
                  kind: "api",
                },
              ],
              controls: [
                {
                  id: "ctrl-reserve-v2",
                  kind: "feature_flag",
                  key: "reserve_lock_v2",
                  environments: ["prod"],
                  condition: "Hold stock reservation lock during checkout",
                  defaultValue: "false",
                },
              ],
            })
          ).proposal,
        );
        await owner.post(
          kb(kbId, `/proposals/${String(editProposal.id)}/approve`),
          {},
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: sceneAPath });

        const partialRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: runR1.id,
            taskIds: [taskB.id],
            save: true,
          }),
        );
        const revR2 = partialRerun.revision!;
        expect(revR2).toBeTruthy();
        expect(revR2).not.toBe(revR1);
        expect(partialRerun.rerunTaskCount).toBe(1);

        const partialTaskA = partialRerun.tasks.find(
          (t) => t.taskId === taskA.id,
        )!;
        const partialTaskB = partialRerun.tasks.find(
          (t) => t.taskId === taskB.id,
        )!;
        expect(partialTaskA.reusedFromParent).toBe(true);
        expect(partialTaskA.evaluatedRevision).toBe(revR1);
        expect(
          partialTaskA.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(true);
        expect(partialTaskB.reusedFromParent).toBe(false);
        expect(partialTaskB.evaluatedRevision).toBe(revR2);
        expect(
          partialTaskB.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(true);

        const autoRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: partialRerun.id,
            save: true,
          }),
        );
        expect(autoRerun.parentRunId).toBe(partialRerun.id);
        expect(autoRerun.revision).toBe(revR2);
        expect(autoRerun.rerunTaskCount).toBe(1);

        const autoTaskA = autoRerun.tasks.find((t) => t.taskId === taskA.id)!;
        const autoTaskB = autoRerun.tasks.find((t) => t.taskId === taskB.id)!;
        expect(autoTaskA.reusedFromParent).toBe(false);
        expect(autoTaskA.evaluatedRevision).toBe(revR2);
        expect(
          autoTaskA.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(false);
        expect(
          autoTaskA.arms
            .find((a) => a.arm === "scenario-kb")
            ?.trace.find((e) => e.stage === "verify")?.ok,
        ).toBe(false);
        expect(autoTaskB.reusedFromParent).toBe(true);
        expect(autoTaskB.evaluatedRevision).toBe(revR2);
        expect(
          autoTaskB.arms.find((a) => a.arm === "scenario-kb")?.passed,
        ).toBe(true);
      },
    );

    test(
      "Wave 2 R4 regression (P1 #1): active checkout/canary control does not override inactive canary control",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R4 P1-1 Control Suffix KB",
          "hybrid",
          "en",
        );
        const rolloutDoc = "docs/release-rollout-policy.md";
        await seed(
          owner,
          kbId,
          rolloutDoc,
          mdDoc(
            "Reference",
            "Checkout Release Rollout Policy",
            "Environment-scoped deployment verification guidelines.",
            "## Rollout Verification\n\nVerify environment-scoped rollout flags before shifting live payment traffic.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: rolloutDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Checkout Release Governance",
                owner: "Release Platform",
                body: "## Boundary\n\nRelease controls match exact keys per target environment.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Checkout Rollout Controls",
                domain: domainPath,
                owner: "Release Platform",
                aliases: ["checkout-rollout-controls"],
                body: "Validate environment-scoped rollout gates during production promotion.",
                steps: [
                  {
                    action: "Check checkout release rollout policy",
                    page: rolloutDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-checkout-canary",
                    kind: "feature_flag",
                    key: "checkout/canary",
                    environments: ["prod"],
                    condition:
                      "Enable checkout/canary traffic split in production",
                    defaultValue: "true",
                  },
                  {
                    id: "ctrl-canary-staging",
                    kind: "feature_flag",
                    key: "canary",
                    environments: ["staging"],
                    condition: "Enable legacy staging gate before promotion",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const prodPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            environment: "prod",
            trust: "current",
          }),
        );
        expect(prodPack.packedMarkdown).toContain("checkout/canary");
        expect(prodPack.packedMarkdown).toContain("[INACTIVE:prod] canary");

        const bench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R4 P1-1 Control Suffix Benchmark",
            datasetVersion: "ds-r4-p1-1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [
              {
                id: "task-r4-p1-1-inactive-canary",
                title: "Require inactive staging canary control in prod",
                query: "checkout-rollout-controls",
                environment: "prod",
                expectedScenarios: [scenePath],
                requiredPages: [rolloutDoc],
                requiredControls: ["canary"],
              },
              {
                id: "task-r4-p1-1-active-checkout-canary",
                title: "Require active prod checkout/canary control",
                query: "checkout-rollout-controls",
                environment: "prod",
                expectedScenarios: [scenePath],
                requiredPages: [rolloutDoc],
                requiredControls: ["checkout/canary"],
              },
            ],
          }),
        );

        const inactiveArm = bench.tasks
          .find((t) => t.taskId === "task-r4-p1-1-inactive-canary")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(inactiveArm.passed).toBe(false);
        expect(inactiveArm.trace.find((e) => e.stage === "route")?.ok).toBe(
          true,
        );
        expect(inactiveArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        const inactiveVerify = inactiveArm.trace.find(
          (e) => e.stage === "verify",
        )!;
        expect(inactiveVerify.ok).toBe(false);
        expect(inactiveVerify.actual ?? "").not.toContain("canary");

        const activeArm = bench.tasks
          .find((t) => t.taskId === "task-r4-p1-1-active-checkout-canary")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(activeArm.passed).toBe(true);
        const activeVerify = activeArm.trace.find((e) => e.stage === "verify")!;
        expect(activeVerify.ok).toBe(true);
        expect(activeVerify.actual ?? "").toContain("checkout/canary");
      },
    );

    test(
      "Wave 2 R4 regression (P1 #2): truncated Setext heading excerpt is not credited in matchedPages",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R4 P1-2 Setext Truncation KB",
          "hybrid",
          "en",
        );
        const txDoc = "docs/transaction-limits.md";
        const txFact = "TX-LIMIT-DUAL-SIGNOFF";
        await seed(
          owner,
          kbId,
          txDoc,
          [
            "---",
            "type: Reference",
            "title: Transaction Limits Policy",
            "status: stable",
            "---",
            "",
            "Transaction limits",
            "------------------",
            `Daily merchant settlement payouts exceeding fifty thousand dollars per tenant require dual treasury approval, automated velocity verification, regional clearinghouse compliance screening, counterparty sanctions attestation, multi-currency liquidity reserve validation, and ledger reconciliation signoff under ${txFact} before wire release is scheduled across regional payout gateways and correspondent banking settlement rails.`,
            "",
          ].join("\n"),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: txDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Payments Governance",
                owner: "Risk Engineering",
                body: "## Boundary\n\nPayout thresholds protect settlement liquidity.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Transaction Limit Enforcement",
                domain: domainPath,
                owner: "Risk Engineering",
                aliases: ["transaction-limits-check"],
                body: "Validate tenant payout volume thresholds prior to settlement dispatch.",
                steps: [
                  {
                    action: "Check transaction limits policy",
                    page: txDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const tightBudget = 385;
        const tightPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: tightBudget,
            trust: "current",
          }),
        );
        expect(tightPack.budget.truncated).toBe(true);
        const packedTx = tightPack.matchedPages.find((p) => p.page === txDoc);
        expect(packedTx).toBeDefined();
        expect(packedTx!.sections.length).toBeGreaterThan(0);
        const txCit = tightPack.citations.find((c) => c.page === txDoc);
        expect(txCit?.excerpt).toBe(
          "Transaction limits\n------------------\n… [truncated]",
        );
        expect(tightPack.packedMarkdown).toContain(
          "Transaction limits\n------------------\n… [truncated]",
        );

        const task: S.BenchmarkTaskSpec = {
          id: "task-r4-p1-2-setext",
          title: "Setext Heading Truncation Check",
          query: "transaction-limits-check",
          expectedScenarios: [scenePath],
          requiredPages: [txDoc],
        };

        const tightBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R4 P1-2 Tight Setext Benchmark",
            datasetVersion: "ds-r4-p1-2-tight",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: tightBudget,
            save: false,
            tasks: [task],
          }),
        );
        const tightArm = tightBench.tasks[0]!.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        expect(tightArm.passed).toBe(false);
        expect(tightArm.trace.find((e) => e.stage === "route")?.ok).toBe(true);
        const tightRetrieve = tightArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(tightRetrieve.ok).toBe(false);
        expect(tightRetrieve.actual ?? "").not.toContain(txDoc);

        const fullBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R4 P1-2 Full Setext Benchmark",
            datasetVersion: "ds-r4-p1-2-full",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [task],
          }),
        );
        const fullArm = fullBench.tasks[0]!.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        expect(fullArm.passed).toBe(true);
        expect(fullArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
      },
    );

    test(
      "Wave 2 R4 regression (P2 #1): page with >240-char heading header and substantive body passes at 6000 tokens",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R4 P2-1 Long Heading Body KB",
          "hybrid",
          "en",
        );
        const policyDoc = "docs/long-heading-policy.md";
        const policyFact = "POLICY-SETTLEMENT-240-OK";
        await seed(
          owner,
          kbId,
          policyDoc,
          [
            "---",
            "type: Reference",
            "title: Cross-Border Settlement Compliance Policy",
            "status: stable",
            "---",
            "",
            "## Cross-Border Settlement Compliance And Multi-Region Treasury Reconciliation Governance",
            "",
            "### Automated Ledger Cutover Windows, Nostro Liquidity Buffers, And Regional Clearinghouse Cutoff Enforcement",
            "",
            "### Dual-Custody Exception Escalation Paths And Regulatory Reporting Retention Requirements",
            "",
            `All cross-border settlement batches exceeding twenty thousand USD must pass automated treasury ledger reconciliation before payout release under ${policyFact}.`,
            "",
          ].join("\n"),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: policyDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Treasury Compliance",
                owner: "Treasury Platform",
                body: "## Boundary\n\nTreasury compliance requires reconciled batches prior to wire release.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Cross-Border Batch Reconciliation",
                domain: domainPath,
                owner: "Treasury Platform",
                aliases: ["cross-border-batch-reconciliation"],
                body: "Reconcile cross-border settlement batches before releasing regional payouts.",
                steps: [
                  {
                    action: "Check cross-border settlement compliance policy",
                    page: policyDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const fullPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: 6000,
            trust: "current",
          }),
        );
        expect(fullPack.budget.truncated).toBe(false);
        const policyCit = fullPack.citations.find((c) => c.page === policyDoc);
        expect(policyCit?.excerpt?.length).toBe(240);
        expect(policyCit?.excerpt ?? "").not.toContain(policyFact);
        expect(fullPack.packedMarkdown).toContain(policyFact);

        const bench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R4 P2-1 Long Heading Body Benchmark",
            datasetVersion: "ds-r4-p2-1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [
              {
                id: "task-r4-p2-1-long-heading",
                title: "Credit page whose body starts after 240-char headings",
                query: "cross-border-batch-reconciliation",
                expectedScenarios: [scenePath],
                requiredPages: [policyDoc],
                requiredFacts: [policyFact],
              },
            ],
          }),
        );
        const arm = bench.tasks[0]!.arms.find((a) => a.arm === "scenario-kb")!;
        expect(arm.passed).toBe(true);
        const retrieve = arm.trace.find((e) => e.stage === "retrieve")!;
        expect(retrieve.ok).toBe(true);
        expect(retrieve.actual ?? "").toContain(policyDoc);
        expect(retrieve.actual ?? "").toContain(policyFact);
      },
    );

    test(
      "Wave 2 R4 regression (P2 #2): automatic rerun detects deleted normalized ./archive/docs/policy.md after partial rerun",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R4 P2-2 Normalized Delete Rerun KB",
          "hybrid",
          "en",
        );
        const archivedDoc = "archive/docs/policy.md";
        const activeDoc = "docs/active-policy.md";
        await seed(
          owner,
          kbId,
          archivedDoc,
          mdDoc(
            "Reference",
            "Archived Vault Retention Policy",
            "Legacy cold storage audit retention rules.",
            "## Vault Retention\n\nLegacy vault archive tapes remain sealed in cold storage for seven years.",
          ),
        );
        await seed(
          owner,
          kbId,
          activeDoc,
          mdDoc(
            "Reference",
            "Realtime Settlement Ledger Policy",
            "Active ledger sync schedule.",
            "## Ledger Sync\n\nRealtime settlement ledger entries sync every five minutes across clearing zones.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: archivedDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: activeDoc });

        const run1 = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R4 P2-2 Baseline Run",
            datasetVersion: "ds-r4-p2-2",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["rag"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: true,
            tasks: [
              {
                id: "task-r4-p2-2-a",
                title: "Require normalized archived policy path",
                query: "Archived Vault Retention Policy",
                requiredPages: ["./archive/docs/policy.md"],
              },
              {
                id: "task-r4-p2-2-b",
                title: "Require active settlement ledger policy",
                query: "Realtime Settlement Ledger Policy",
                requiredPages: [activeDoc],
              },
            ],
          }),
        );
        const revR1 = run1.revision!;
        expect(revR1).toBeTruthy();
        for (const tr of run1.tasks) {
          expect(tr.evaluatedRevision).toBe(revR1);
          expect(tr.arms.find((a) => a.arm === "rag")?.passed).toBe(true);
        }

        await owner.del(
          kb(kbId, `/pages/content?path=${encodeURIComponent(archivedDoc)}`),
        );

        const partialRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: run1.id,
            taskIds: ["task-r4-p2-2-b"],
            save: true,
          }),
        );
        const revR2 = partialRerun.revision!;
        expect(revR2).toBeTruthy();
        expect(revR2).not.toBe(revR1);
        expect(partialRerun.rerunTaskCount).toBe(1);

        const partialTaskA = partialRerun.tasks.find(
          (t) => t.taskId === "task-r4-p2-2-a",
        )!;
        const partialTaskB = partialRerun.tasks.find(
          (t) => t.taskId === "task-r4-p2-2-b",
        )!;
        expect(partialTaskA.reusedFromParent).toBe(true);
        expect(partialTaskA.evaluatedRevision).toBe(revR1);
        expect(partialTaskA.arms.find((a) => a.arm === "rag")?.passed).toBe(
          true,
        );
        expect(partialTaskB.reusedFromParent).toBe(false);
        expect(partialTaskB.evaluatedRevision).toBe(revR2);
        expect(partialTaskB.arms.find((a) => a.arm === "rag")?.passed).toBe(
          true,
        );

        const autoRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: partialRerun.id,
            save: true,
          }),
        );
        expect(autoRerun.parentRunId).toBe(partialRerun.id);
        expect(autoRerun.revision).toBe(revR2);
        expect(autoRerun.rerunTaskCount).toBe(1);

        const autoTaskA = autoRerun.tasks.find(
          (t) => t.taskId === "task-r4-p2-2-a",
        )!;
        const autoTaskB = autoRerun.tasks.find(
          (t) => t.taskId === "task-r4-p2-2-b",
        )!;
        expect(autoTaskA.reusedFromParent).toBe(false);
        expect(autoTaskA.evaluatedRevision).toBe(revR2);
        const autoTaskAArm = autoTaskA.arms.find((a) => a.arm === "rag")!;
        expect(autoTaskAArm.passed).toBe(false);
        expect(autoTaskAArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          false,
        );
        expect(autoTaskB.reusedFromParent).toBe(true);
        expect(autoTaskB.evaluatedRevision).toBe(revR2);
        expect(autoTaskB.arms.find((a) => a.arm === "rag")?.passed).toBe(true);
      },
    );

    test(
      "Wave 2 R5 regression (P1 #1): 200-token pack with checkout/canary does not credit standalone canary",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R5 P1-1 Token Boundary KB",
          "hybrid",
          "en",
        );
        const rolloutDoc = "docs/r5-rollout-policy.md";
        await seed(
          owner,
          kbId,
          rolloutDoc,
          mdDoc(
            "Reference",
            "Release Rollout Policy",
            "Production gate verification policy.",
            "## Rollout Verification\n\nVerify active deployment gates before shifting production traffic.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: rolloutDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Release Governance",
                owner: "Release Platform",
                body: "## Boundary\n\nProduction rollout gates require exact control matching.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "R5 Budgeted Rollout Controls",
                domain: domainPath,
                owner: "Release Platform",
                aliases: ["r5-budgeted-rollout-controls"],
                body: "Validate active rollout gates during production promotion.",
                steps: [
                  {
                    action: "Check release rollout policy",
                    page: rolloutDoc,
                    kind: "api",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-checkout-canary",
                    kind: "feature_flag",
                    key: "checkout/canary",
                    environments: ["prod"],
                    condition:
                      "Enable checkout/canary progressive production traffic split across regional payment gateways with strict telemetry verification and automated rollback thresholds before global promotion",
                    defaultValue: "true",
                  },
                  {
                    id: "ctrl-canary-prod",
                    kind: "feature_flag",
                    key: "canary",
                    environments: ["prod"],
                    condition:
                      "Enable standalone production gate after checkout promotion completes",
                    defaultValue: "true",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const pack200 = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            environment: "prod",
            maxTokens: 200,
            trust: "current",
          }),
        );
        expect(pack200.budget.truncated).toBe(true);
        expect(pack200.packedMarkdown).toContain("checkout/canary");
        expect(
          /(?:^|[^a-z0-9_./-])canary(?![a-z0-9_/-])(?!\.[a-z0-9_])/iu.test(
            pack200.packedMarkdown,
          ),
        ).toBe(false);

        const bench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R5 P1-1 200-Token Compound Control Benchmark",
            datasetVersion: "ds-r5-p1-1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 200,
            save: false,
            tasks: [
              {
                id: "task-r5-p1-1-standalone-canary",
                title: "Require truncated standalone canary at 200 tokens",
                query: "r5-budgeted-rollout-controls",
                environment: "prod",
                expectedScenarios: [scenePath],
                requiredControls: ["canary"],
              },
              {
                id: "task-r5-p1-1-checkout-canary",
                title: "Require packed checkout/canary at 200 tokens",
                query: "r5-budgeted-rollout-controls",
                environment: "prod",
                expectedScenarios: [scenePath],
                requiredControls: ["checkout/canary"],
              },
            ],
          }),
        );

        const standaloneArm = bench.tasks
          .find((t) => t.taskId === "task-r5-p1-1-standalone-canary")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        expect(standaloneArm.passed).toBe(false);
        expect(standaloneArm.trace.find((e) => e.stage === "route")?.ok).toBe(
          true,
        );
        const standaloneVerify = standaloneArm.trace.find(
          (e) => e.stage === "verify",
        )!;
        expect(standaloneVerify.ok).toBe(false);
        expect(standaloneVerify.actual ?? "").not.toContain("canary");

        const compoundArm = bench.tasks
          .find((t) => t.taskId === "task-r5-p1-1-checkout-canary")!
          .arms.find((a) => a.arm === "scenario-kb")!;
        const compoundVerify = compoundArm.trace.find(
          (e) => e.stage === "verify",
        )!;
        expect(compoundVerify.ok).toBe(true);
        expect(compoundVerify.actual ?? "").toContain("checkout/canary");
      },
    );

    test(
      "Wave 2 R5 regression (P1 #2): multiline and single-char Setext heading truncation is not credited in matchedPages",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R5 P1-2 Multiline Setext KB",
          "hybrid",
          "en",
        );
        const txDoc = "docs/r5-transaction-limits.md";
        const txFact = "TX-R5-SETEXT-SIGNOFF";
        await seed(
          owner,
          kbId,
          txDoc,
          [
            "---",
            "type: Reference",
            "title: Transaction Limits Policy",
            "status: stable",
            "---",
            "",
            "Transaction",
            "limits",
            "-",
            `Daily merchant settlement payouts exceeding fifty thousand dollars per tenant require dual treasury approval, automated velocity verification, regional clearinghouse compliance screening, counterparty sanctions attestation, multi-currency liquidity reserve validation, and ledger reconciliation signoff under ${txFact} before wire release is scheduled across regional payout gateways and correspondent banking settlement rails.`,
            "",
          ].join("\n"),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: txDoc });

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/domains"), {
                title: "Payments Governance",
                owner: "Risk Engineering",
                body: "## Boundary\n\nPayout thresholds protect settlement liquidity.",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const scenePath = String(
          asRecord(
            (
              await owner.post(kb(kbId, "/scenarios"), {
                title: "Multiline Setext Limit Enforcement",
                domain: domainPath,
                owner: "Risk Engineering",
                aliases: ["r5-multiline-setext-check"],
                body: "Validate tenant payout volume thresholds prior to settlement dispatch.",
                steps: [
                  {
                    action: "Check transaction limits policy",
                    page: txDoc,
                    kind: "api",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbId, "/pages/verify"), {
          page: scenePath,
          publish: true,
        });

        const tightBudget = 395;
        const tightPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId,
            scenario: scenePath,
            maxTokens: tightBudget,
            trust: "current",
          }),
        );
        expect(tightPack.budget.truncated).toBe(true);
        const packedTx = tightPack.matchedPages.find((p) => p.page === txDoc);
        expect(packedTx).toBeDefined();
        expect(packedTx!.sections.length).toBeGreaterThan(0);
        const txCit = tightPack.citations.find((c) => c.page === txDoc);
        expect(txCit?.excerpt).toBe("Transaction\nlimits\n-\n… [truncated]");
        expect(tightPack.packedMarkdown).toContain(
          "Transaction\nlimits\n-\n… [truncated]",
        );

        const task: S.BenchmarkTaskSpec = {
          id: "task-r5-p1-2-multiline-setext",
          title: "Multiline Single-Char Setext Truncation Check",
          query: "r5-multiline-setext-check",
          expectedScenarios: [scenePath],
          requiredPages: [txDoc],
        };

        const tightBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R5 P1-2 Tight Multiline Setext Benchmark",
            datasetVersion: "ds-r5-p1-2-tight",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: tightBudget,
            save: false,
            tasks: [task],
          }),
        );
        const tightArm = tightBench.tasks[0]!.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        expect(tightArm.passed).toBe(false);
        expect(tightArm.trace.find((e) => e.stage === "route")?.ok).toBe(true);
        const tightRetrieve = tightArm.trace.find(
          (e) => e.stage === "retrieve",
        )!;
        expect(tightRetrieve.ok).toBe(false);
        expect(tightRetrieve.actual ?? "").not.toContain(txDoc);

        const fullBench = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R5 P1-2 Full Multiline Setext Benchmark",
            datasetVersion: "ds-r5-p1-2-full",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["scenario-kb"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: false,
            tasks: [task],
          }),
        );
        const fullArm = fullBench.tasks[0]!.arms.find(
          (a) => a.arm === "scenario-kb",
        )!;
        expect(fullArm.passed).toBe(true);
        expect(fullArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
      },
    );

    test(
      "Wave 2 R5 regression (P2 #1): archive/./docs/policy.md matches archive/docs/policy.md in scoring and automatic rerun",
      { timeout: 60_000 },
      async () => {
        const kbId = await mkKb(
          owner,
          "Wave2 R5 P2-1 Internal Dot Path KB",
          "hybrid",
          "en",
        );
        const archivedDoc = "archive/docs/policy.md";
        const activeDoc = "docs/r5-active-policy.md";
        await seed(
          owner,
          kbId,
          archivedDoc,
          mdDoc(
            "Reference",
            "R5 Archived Vault Retention Policy",
            "Legacy cold storage audit retention rules.",
            "## Vault Retention\n\nLegacy vault archive tapes remain sealed in cold storage for seven years.",
          ),
        );
        await seed(
          owner,
          kbId,
          activeDoc,
          mdDoc(
            "Reference",
            "R5 Realtime Settlement Ledger Policy",
            "Active ledger sync schedule.",
            "## Ledger Sync\n\nRealtime settlement ledger entries sync every five minutes across clearing zones.",
          ),
        );
        await owner.post(kb(kbId, "/pages/verify"), { page: archivedDoc });
        await owner.post(kb(kbId, "/pages/verify"), { page: activeDoc });

        const run1 = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/run"), {
            name: "R5 P2-1 Baseline Run",
            datasetVersion: "ds-r5-p2-1",
            sutVersion: "sut-1.0.0",
            evaluatorVersion: "eval-1.0.0",
            arms: ["rag"],
            executionMode: "deterministic-sim",
            maxTokens: 6000,
            save: true,
            tasks: [
              {
                id: "task-r5-p2-1-a",
                title: "Require internal-dot archived policy path",
                query: "R5 Archived Vault Retention Policy",
                requiredPages: ["archive/./docs/policy.md"],
              },
              {
                id: "task-r5-p2-1-b",
                title: "Require active settlement ledger policy",
                query: "R5 Realtime Settlement Ledger Policy",
                requiredPages: [activeDoc],
              },
            ],
          }),
        );
        const run1TaskAArm = run1.tasks
          .find((t) => t.taskId === "task-r5-p2-1-a")!
          .arms.find((a) => a.arm === "rag")!;
        expect(run1TaskAArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          true,
        );
        expect(run1TaskAArm.passed).toBe(true);
        const run1TaskBArm = run1.tasks
          .find((t) => t.taskId === "task-r5-p2-1-b")!
          .arms.find((a) => a.arm === "rag")!;
        expect(run1TaskBArm.passed).toBe(true);

        await owner.del(
          kb(kbId, `/pages/content?path=${encodeURIComponent(archivedDoc)}`),
        );

        const autoRerun = S.BenchmarkRunSchema.parse(
          await api.post(kb(kbId, "/benchmarks/rerun"), {
            parentRunId: run1.id,
            save: true,
          }),
        );
        expect(autoRerun.parentRunId).toBe(run1.id);
        expect(autoRerun.rerunTaskCount).toBe(1);

        const autoTaskA = autoRerun.tasks.find(
          (t) => t.taskId === "task-r5-p2-1-a",
        )!;
        const autoTaskB = autoRerun.tasks.find(
          (t) => t.taskId === "task-r5-p2-1-b",
        )!;
        expect(autoTaskA.reusedFromParent).toBe(false);
        const autoTaskAArm = autoTaskA.arms.find((a) => a.arm === "rag")!;
        expect(autoTaskAArm.passed).toBe(false);
        expect(autoTaskAArm.trace.find((e) => e.stage === "retrieve")?.ok).toBe(
          false,
        );
        expect(autoTaskB.reusedFromParent).toBe(true);
        expect(autoTaskB.arms.find((a) => a.arm === "rag")?.passed).toBe(true);
      },
    );
  },
);
