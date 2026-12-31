import { afterAll, beforeAll, describe, expect, test } from "e2e";
import * as S from "../../../packages/shared/dist/index.js";
import {
  type ApiClient,
  asRecord,
  createClient,
  mdDoc,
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
    let baseUrl = "";
    let owner!: ApiClient;
    let api!: ApiClient;
    let prevAllowLocalGit: string | undefined;

    beforeAll(async () => {
      prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
      process.env.ALLOW_LOCAL_GIT_PATHS = "true";
      const b = await harness.boot("okfkb-livex-gate4-", {
        API_KEY_SECRET: PROD_SECRET,
      });
      baseUrl = b.baseUrl;
      owner = (
        await b.setupOwner(
          "livex-g4@okf-livex.test",
          "LiveX Gate4 Owner",
          "LivexGate4Pass123!",
          "LiveX Benchmark Workspace",
          "10.0.14.1",
        )
      ).client;
      const key = await owner.createKey({
        name: "LiveX Gate4 Admin Key",
        role: "admin",
        scopes: ["kb:read", "kb:write", "kb:admin"],
      });
      api = createClient(baseUrl, { token: key.secretKey });
    });

    afterAll(async () => {
      if (prevAllowLocalGit === undefined)
        delete process.env.ALLOW_LOCAL_GIT_PATHS;
      else process.env.ALLOW_LOCAL_GIT_PATHS = prevAllowLocalGit;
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
  },
);
