import { afterAll, beforeAll, describe, expect, test } from "e2e";
import assert from "node:assert/strict";
import path from "node:path";
import * as S from "../../../packages/shared/dist/index.js";
import {
  parseFrontmatterBlock,
  parseFrontmatterFields,
  parseYamlFast,
  readFrontmatterField,
  splitFrontmatter,
  validateOkfFrontmatter,
} from "../../../packages/okf-core/dist/index.js";
import {
  type ApiClient,
  asRecord,
  cleanEnv,
  createClient,
  extractSessionCookie,
  httpRequest,
  mdDoc,
  type Rec,
  recs,
  runCliAsync,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-livex-scenarios-ledger-secret-0123456789abcdef";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const mkKb = (c: ApiClient, name: string, mode = "hybrid", language = "zh") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { commitMessage: `Seed ${p}` });
const pageMd = async (c: ApiClient, id: string, p: string) =>
  String(asRecord((await c.getPage(id, p)).page).markdown);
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
  "LiveX Gates 1 & 2: Multi-Chain Scenarios, Progressive Context & Verification Ledger E2E",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let baseUrl = "";
    let owner!: ApiClient;
    let api!: ApiClient;
    let apiKey = "";
    let prevAllowLocalGit: string | undefined;

    beforeAll(async () => {
      prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
      process.env.ALLOW_LOCAL_GIT_PATHS = "true";
      const b = await harness.boot("okfkb-livex-gate12-", {
        API_KEY_SECRET: PROD_SECRET,
      });
      baseUrl = b.baseUrl;
      owner = (
        await b.setupOwner(
          "livex-g12@okf-livex.test",
          "LiveX Gate12 Owner",
          "LivexGate12Pass123!",
          "LiveX Scenarios Workspace",
          "10.0.12.1",
        )
      ).client;
      const key = await owner.createKey({
        name: "LiveX Gate12 Full Key",
        role: "admin",
        scopes: ["kb:read", "kb:write", "kb:admin"],
      });
      apiKey = key.secretKey;
      api = createClient(baseUrl, { token: apiKey });
    });

    afterAll(async () => {
      if (prevAllowLocalGit === undefined)
        delete process.env.ALLOW_LOCAL_GIT_PATHS;
      else process.env.ALLOW_LOCAL_GIT_PATHS = prevAllowLocalGit;
      await harness.cleanup();
    });

    test("legacy linear-steps OKF v0.3 scenarios remain 100% compatible", async () => {
      const kbId = await mkKb(owner, "Legacy Compatibility KB");
      const rulePath = "policy/legacy-refund.md";
      const codePath = "code/legacy-handler.md";
      await seed(
        owner,
        kbId,
        rulePath,
        mdDoc(
          "Guide",
          "旧版退款规则",
          "Legacy refund policy.",
          "## 退款时效\n\n原路退回在 T+1 工作日内到账。",
        ),
      );
      await seed(
        owner,
        kbId,
        codePath,
        `---\ntype: Reference\ntitle: 旧版退款入口\nstatus: stable\nsources:\n  - resource: repo://legacy/src/refund.ts\n---\n\n# 旧版退款入口\n\n## 实现\n\nprocessLegacyRefund executes refund state transition.\n`,
      );
      const domain = String(
        asRecord(
          (
            await owner.post(kb(kbId, "/domains"), {
              title: "旧版支付域",
              owner: "支付核心组",
              body: "## 边界\n\n负责传统单链路原路退款。",
            })
          ).page,
        ).path,
      );
      await owner.post(kb(kbId, "/pages/verify"), {
        page: domain,
        publish: true,
      });
      const draft = asRecord(
        (
          await owner.post(kb(kbId, "/scenarios"), {
            title: "旧版原路退款",
            domain,
            owner: "支付核心组",
            aliases: ["传统退款"],
            body: "## 业务规则\n\n仅支持全额原路退回。",
            steps: [
              { action: "核对退款时效", page: rulePath },
              {
                action: "核对退款入口",
                page: codePath,
                symbol: "processLegacyRefund",
              },
            ],
          })
        ).page,
      );
      const scenePath = String(draft.path);
      await owner.post(kb(kbId, "/pages/verify"), {
        page: scenePath,
        publish: true,
      });

      const md = await pageMd(owner, kbId, scenePath);
      expect(validateOkfFrontmatter(md).valid).toBe(true);
      expect(md).toContain("x-okfkb-scenario:");

      const catalog = S.ScenarioListSchema.parse(
        await owner.get(kb(kbId, "/scenarios")),
      );
      const report = catalog.items.find((i) => i.path === scenePath);
      expect(report?.state).toBe("ready");
      expect(report?.steps.map((st) => st.state)).toEqual([
        "current",
        "current",
      ]);
      expect(report?.chains).toBeUndefined();
      expect(report?.controls).toBeUndefined();

      const index = S.ContextPackResponseSchema.parse(
        await api.post("/api/v1/context/pack", {
          kbId,
          scenariosOnly: true,
          query: "传统退款时效",
        }),
      );
      expect(index.scenarios?.map((s) => s.path)).toEqual([scenePath]);

      const packed = S.ContextPackResponseSchema.parse(
        await api.post("/api/v1/context/pack", {
          kbId,
          scenario: scenePath,
          trust: "current",
        }),
      );
      expect(packed.matchedPages.map((p) => p.page)).toEqual([
        scenePath,
        domain,
        rulePath,
        codePath,
      ]);
      expect(packed.packedMarkdown).toContain("负责传统单链路原路退款。");
      expect(packed.packedMarkdown).toContain("processLegacyRefund");
    });

    test(
      "rich multi-chain scenario saves, rejects cycles, compiles offline with signals + auto-escalated kb_requests, and packs chain/env/cross-KB context online + offline",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Payments Refund KB");
        const kbB = await mkKb(owner, "Shared Platform KB");

        const sharedCapPath = "shared/idempotency-guard.md";
        await seed(
          owner,
          kbB,
          sharedCapPath,
          `---\ntype: Reference\ntitle: 分布式幂等锁共享能力\ndescription: Cross-KB distributed idempotency guard for payment callbacks.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: repo://shared-sdk/src/idempotency.ts\n---\n\n# 分布式幂等锁共享能力\n\n## 幂等校验合同\n\nSHARED-IDEMPOTENCY-CONTRACT: 所有回调必须按 (merchantId, refundNo) 加 Redis 幂等锁，重复回调返回 200。\n`,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: sharedCapPath,
        });

        const refundRepoDir = harness.initGitRepo(
          "okfkb-livex-refund-svc-",
          {
            "src/callback-router.ts": [
              "export function verifyRefundSignature(payload: string) {",
              "  return payload.length > 0;",
              "}",
              "export function handleRefundCallback(payload: string) {",
              "  verifyRefundSignature(payload);",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              "    return dispatchRefundSync(payload);",
              "  }",
              "  return reconcileActiveQuery(payload);",
              "}",
              'router.post("/api/v2/refund/callback", handleRefundCallback);',
              "",
            ].join("\n"),
            "src/refund-processor.ts": [
              "export function dispatchRefundSync(payload: string) {",
              "  applyIdempotencyGuard(payload);",
              '  bus.publish("refund.completed", payload);',
              "  return retryRefundDispatch(payload);",
              "}",
              "export function retryRefundDispatch(payload: string) {",
              "  return payload;",
              "}",
              "export function reconcileActiveQuery(payload: string) {",
              "  return payload;",
              "}",
              "",
            ].join("\n"),
            "src/unregistered-audit-consumer.ts": [
              "export function onUnregisteredRefundAudit(evt: string) {",
              "  return evt;",
              "}",
              'bus.subscribe("refund.completed", onUnregisteredRefundAudit);',
              "",
            ].join("\n"),
            "config/prod-east.json": JSON.stringify(
              {
                environments: ["prod-east"],
                gray_refund_v2: {
                  enabled: true,
                  environments: ["prod-east"],
                  percent: 50,
                },
              },
              null,
              2,
            ),
          },
          "Seed refund-service repo",
        );
        const gatewayRepoDir = harness.initGitRepo(
          "okfkb-livex-gateway-adapter-",
          {
            "src/gateway-webhook.ts": [
              "export function invokeRefundWebhook(body: string) {",
              "  return handleRefundCallback(body);",
              "}",
              "",
            ].join("\n"),
          },
          "Seed gateway-adapter repo",
        );
        const refundSha = gitHead(refundRepoDir);
        const gatewaySha = gitHead(gatewayRepoDir);

        const refundSrc = asRecord(
          (
            await owner.post(
              kb(kbA, "/sources"),
              { type: "git", name: "refund-service", uri: refundRepoDir },
              201,
            )
          ).source,
        );
        const gatewaySrc = asRecord(
          (
            await owner.post(
              kb(kbA, "/sources"),
              { type: "git", name: "gateway-adapter", uri: gatewayRepoDir },
              201,
            )
          ).source,
        );
        const refundRepoUri = String(refundSrc.uri ?? refundRepoDir);
        const gatewayRepoUri = String(gatewaySrc.uri ?? gatewayRepoDir);

        const syncDoc = "docs/callback-sync.md";
        const asyncDoc = "docs/async-retry.md";
        const queryDoc = "docs/active-query.md";
        const settleDoc = "docs/settlement-reconcile.md";
        await seed(
          owner,
          kbA,
          syncDoc,
          `---\ntype: Reference\ntitle: 退款同步回调入口\nstatus: stable\nsources:\n  - resource: repo://src/callback-router.ts\n  - resource: repo://src/refund-processor.ts\n---\n\n# 退款同步回调入口\n\n## 同步回调处理\n\nSYNC-CALLBACK-STEP: handleRefundCallback 验签后在 gray_refund_v2 灰度开关开启时执行 dispatchRefundSync 并发布 refund.completed 事件。\n`,
        );
        await seed(
          owner,
          kbA,
          asyncDoc,
          `---\ntype: Reference\ntitle: 退款异步重试与消费\nstatus: stable\nsources:\n  - resource: repo://src/refund-processor.ts\n---\n\n# 退款异步重试与消费\n\n## 异步补偿\n\nASYNC-RETRY-STEP: retryRefundDispatch 负责退单通知失败后的指数退避重试。\n`,
        );
        await seed(
          owner,
          kbA,
          queryDoc,
          `---\ntype: Reference\ntitle: 退款主动查单兜底\nstatus: stable\nsources:\n  - resource: repo://src/refund-processor.ts\n---\n\n# 退款主动查单兜底\n\n## 主动查单\n\nACTIVE-QUERY-ONLY-TOKEN: reconcileActiveQuery 仅在回调超时 15 分钟未收到时由定时任务触发。\n`,
        );
        await seed(
          owner,
          kbA,
          settleDoc,
          mdDoc(
            "Guide",
            "清结算对账规范",
            "Settlement reconciliation spec.",
            "## 对账规则\n\nSETTLEMENT-RECONCILE-STEP: 每日 02:00 对账渠道流水与退款终态。",
          ),
        );
        for (const p of [syncDoc, asyncDoc, queryDoc, settleDoc]) {
          await owner.post(kb(kbA, "/pages/verify"), { page: p });
        }

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "支付退款",
                owner: "支付交易组",
                body: "## 业务边界\n\nDOMAIN-BOUNDARY-RULE: 支付退款域仅负责原路退回、渠道回调验签与状态机流转，不直接修改财务总账。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const secondaryScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "退款清结算对账",
                domain: domainPath,
                owner: "支付交易组",
                body: "## 规则\n\n渠道终态与财务对账单按日核对。",
                steps: [{ action: "核对清结算对账规范", page: settleDoc }],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: secondaryScenePath,
          publish: true,
        });

        const richSpec = {
          title: "渠道退款回调处理",
          domain: domainPath,
          owner: "支付交易组",
          aliases: ["退款回调", "refund-callback"],
          body: [
            "SCENARIO-ONLY-PREAMBLE-RULE: 渠道回调验签失败时必须返回 HTTP 400 且严禁推进退款终态。",
            "",
            "## 核心业务规则",
            "",
            "灰度开启 `gray_refund_v2` 后，同步回调直接进入 `callback-sync` 链路并调用跨库幂等锁。",
          ].join("\n"),
          steps: [
            {
              action: "核对同步回调入口",
              page: syncDoc,
              kind: "api",
              symbol: "handleRefundCallback",
              direction: "calls",
              chainId: "callback-sync",
            },
            {
              action: "调用跨库幂等锁共享能力",
              page: sharedCapPath,
              refKind: "shared_capability",
              refKbId: kbB,
              direction: "calls",
              chainId: "callback-sync",
            },
            {
              action: "核对异步重试链路",
              page: asyncDoc,
              kind: "event",
              symbol: "refund.completed",
              direction: "publishes",
              chainId: "async-retry",
            },
            {
              action: "关联下游清结算对账场景",
              page: secondaryScenePath,
              refKind: "scenario",
              direction: "calls",
              chainId: "async-retry",
            },
            {
              action: "核对主动查单兜底",
              page: queryDoc,
              kind: "exception",
              symbol: "reconcileActiveQuery",
              direction: "compensates",
              chainId: "active-query",
            },
          ],
          chains: [
            {
              id: "callback-sync",
              name: "渠道同步回调主链",
              entry: "POST /api/v2/refund/callback",
              kind: "sync",
              condition: "渠道实时推送回调报文",
              controlIds: ["ctrl-gray-v2"],
              steps: [
                {
                  action: "核对同步回调入口",
                  page: syncDoc,
                  kind: "api",
                  symbol: "handleRefundCallback",
                  direction: "calls",
                  chainId: "callback-sync",
                },
                {
                  action: "调用跨库幂等锁共享能力",
                  page: sharedCapPath,
                  refKind: "shared_capability",
                  refKbId: kbB,
                  direction: "calls",
                  chainId: "callback-sync",
                },
              ],
              branches: [
                {
                  condition: "异步投递 refund.completed 后执行重试与对账",
                  targetChainId: "async-retry",
                  rationale: "仅在异步事件消费阶段执行，同步回调主链不展开",
                },
                {
                  condition: "回调超时 15 分钟未收到渠道推送",
                  targetChainId: "active-query",
                  rationale: "仅用于回调丢单后的主动查单兜底路径",
                },
              ],
            },
            {
              id: "async-retry",
              name: "异步重试与对账链路",
              entry: "refund.completed",
              kind: "async",
              condition: "订阅 refund.completed 主题",
              steps: [
                {
                  action: "核对异步重试链路",
                  page: asyncDoc,
                  kind: "event",
                  symbol: "refund.completed",
                  direction: "consumes",
                  chainId: "async-retry",
                },
                {
                  action: "关联下游清结算对账场景",
                  page: secondaryScenePath,
                  refKind: "scenario",
                  direction: "calls",
                  chainId: "async-retry",
                },
              ],
            },
            {
              id: "active-query",
              name: "超时主动查单链路",
              entry: "reconcileActiveQuery",
              kind: "fallback",
              condition: "回调超时 15 分钟未收到",
              steps: [
                {
                  action: "核对主动查单兜底",
                  page: queryDoc,
                  kind: "exception",
                  symbol: "reconcileActiveQuery",
                  direction: "compensates",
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
              condition: "prod-east 50% 灰度流量启用 V2 同步回调处理",
              resource: "repo://config/prod-east.json",
              defaultValue: "true",
            },
            {
              id: "ctrl-staging-mock",
              kind: "feature_flag",
              key: "staging_mock_channel",
              environments: ["staging"],
              condition: "仅 staging 环境启用模拟银行回调",
              defaultValue: "false",
            },
          ],
          claimBindings: [
            {
              id: "cb-verify-sig",
              statement:
                "handleRefundCallback 验签通过后依据 gray_refund_v2 路由",
              chainId: "callback-sync",
              controlIds: ["ctrl-gray-v2"],
              resource: "repo://src/callback-router.ts#L4-L10",
              revision: refundSha,
              environment: "prod-east",
            },
          ],
          sharedDependencies: [
            {
              id: "dep-idempotency",
              kind: "shared_capability",
              kbId: kbB,
              page: sharedCapPath,
              role: "回调幂等去重保护",
              chainId: "callback-sync",
            },
            {
              id: "dep-reconcile",
              kind: "scenario",
              page: secondaryScenePath,
              role: "异步终态日终对账",
              chainId: "async-retry",
            },
          ],
          repoBaselines: [
            {
              repository: refundRepoUri,
              sourceId: String(refundSrc.id),
              commitSha: refundSha,
              environment: "prod-east",
            },
            {
              repository: gatewayRepoUri,
              sourceId: String(gatewaySrc.id),
              commitSha: gatewaySha,
              environment: "prod-east",
            },
          ],
        };

        const richDraft = asRecord(
          (await owner.post(kb(kbA, "/scenarios"), richSpec)).page,
        );
        const richPath = String(richDraft.path);
        await owner.post(kb(kbA, "/pages/verify"), {
          page: richPath,
          publish: true,
        });

        const catalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbA, "/scenarios")),
        );
        const richReport = catalog.items.find((i) => i.path === richPath);
        expect(richReport?.state).toBe("ready");
        expect(richReport?.chains?.map((c) => c.id)).toEqual([
          "callback-sync",
          "async-retry",
          "active-query",
        ]);
        expect(richReport?.controls?.map((c) => c.key)).toEqual([
          "gray_refund_v2",
          "staging_mock_channel",
        ]);
        expect(richReport?.repoBaselines).toHaveLength(2);
        expect(
          richReport?.sharedDependencies?.find((d) => d.page === sharedCapPath)
            ?.state,
        ).toBe("confirmed");

        await owner.post(
          kb(kbA, "/scenarios"),
          {
            title: "非法业务域引用测试",
            domain: domainPath,
            owner: "支付交易组",
            body: "## 规则\n\n测试禁止引用业务域。",
            steps: [{ action: "错误引用业务域", page: domainPath }],
          },
          400,
        );

        const secondaryDetail = catalog.items.find(
          (i) => i.path === secondaryScenePath,
        );
        expect(secondaryDetail).toBeDefined();
        await owner.post(
          kb(kbA, "/scenarios"),
          {
            path: secondaryScenePath,
            expectedVersionHash: secondaryDetail!.versionHash,
            title: "退款清结算对账",
            domain: domainPath,
            owner: "支付交易组",
            body: "## 规则\n\n尝试形成环依赖。",
            steps: [
              { action: "核对清结算对账规范", page: settleDoc },
              {
                action: "反向循环依赖主回调场景",
                page: richPath,
                refKind: "scenario",
              },
            ],
          },
          400,
        );

        const compiled = S.ScenarioCompilationSchema.parse(
          await api.post(kb(kbA, "/scenarios/compile"), {
            query: "渠道退款回调处理 handleRefundCallback refund.completed",
            domain: domainPath,
            title: "渠道退款回调编纂验证",
            owner: "支付交易组",
            environment: "prod-east",
            symbols: ["handleRefundCallback", "refund.completed"],
            mode: "fallback",
            escalateGaps: true,
            includeCrossKbIds: [kbB],
          }),
        );
        expect(compiled.synthesisMode).toBe("deterministic-fallback");
        expect(compiled.callChains?.length ?? 0).toBeGreaterThan(0);
        expect(compiled.reverseCallers?.length ?? 0).toBeGreaterThan(0);
        expect(
          compiled.reverseCallers?.some(
            (rc) =>
              rc.caller === "invokeRefundWebhook" &&
              rc.target === "handleRefundCallback",
          ),
        ).toBe(true);
        expect(
          compiled.mqConsumers?.some(
            (m) => m.topic === "refund.completed" && m.role === "publisher",
          ),
        ).toBe(true);
        expect(
          compiled.mqConsumers?.some(
            (m) =>
              m.topic === "refund.completed" &&
              m.role === "consumer" &&
              m.handler === "onUnregisteredRefundAudit",
          ),
        ).toBe(true);
        expect(
          compiled.registrations?.some((r) =>
            r.target.includes("/api/v2/refund/callback"),
          ),
        ).toBe(true);
        expect(
          compiled.compensations?.some(
            (c) => c.symbol === "retryRefundDispatch",
          ),
        ).toBe(true);
        expect(compiled.repoBaselines?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(
          compiled.detectedControls?.some((c) => c.key === "gray_refund_v2"),
        ).toBe(true);
        expect(compiled.escalationCandidates?.length ?? 0).toBeGreaterThan(0);
        expect(compiled.escalatedRequestIds?.length ?? 0).toBeGreaterThan(0);

        const requestsAfterCompile = recs(
          (await owner.get(kb(kbA, "/requests?scope=team"))).items,
        );
        for (const reqId of compiled.escalatedRequestIds ?? []) {
          expect(requestsAfterCompile.some((r) => r.id === reqId)).toBe(true);
        }

        const assertChainPack = (pack: S.ContextPackResponse) => {
          const primaryMarkdown =
            pack.packedMarkdown.split("## Related Neighbor Pages")[0] ??
            pack.packedMarkdown;
          expect(primaryMarkdown).toContain("SCENARIO-ONLY-PREAMBLE-RULE");
          expect(primaryMarkdown).toContain("DOMAIN-BOUNDARY-RULE");
          expect(primaryMarkdown).toContain("SYNC-CALLBACK-STEP");
          expect(primaryMarkdown).toContain("SHARED-IDEMPOTENCY-CONTRACT");
          expect(primaryMarkdown).not.toContain("ACTIVE-QUERY-ONLY-TOKEN");
          expect(pack.activeChain?.id).toBe("callback-sync");
          const exQuery = pack.excludedChains?.find(
            (c) => c.id === "active-query",
          );
          expect(exQuery).toBeDefined();
          expect(exQuery?.reason).toContain("主动查单兜底");
          expect(
            pack.activeControls?.find((c) => c.key === "gray_refund_v2")
              ?.appliesToEnvironment,
          ).toBe(true);
          expect(
            pack.activeControls?.find((c) => c.key === "staging_mock_channel")
              ?.appliesToEnvironment,
          ).toBe(false);
          expect(
            pack.sharedDependencies?.find((d) => d.page === sharedCapPath)
              ?.included,
          ).toBe(true);
          expect(pack.matchedPages.some((p) => p.page === queryDoc)).toBe(
            false,
          );
          expect(pack.verificationProtocol?.maxEvidenceReads).toBeGreaterThan(
            0,
          );
          expect(pack.verificationProtocol?.gapReportTool).toBe(
            "kb_ledger_record",
          );
        };

        const httpPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId: kbA,
            scenario: richPath,
            chain: "callback-sync",
            environment: "prod-east",
            includeShared: true,
            trust: "current",
          }),
        );
        assertChainPack(httpPack);

        const mcpPack = S.ContextPackResponseSchema.parse(
          await api.mcpTool(
            "kb_context",
            {
              kbId: kbA,
              scenario: richPath,
              chain: "callback-sync",
              environment: "prod-east",
              includeShared: true,
              trust: "current",
            },
            "?profile=agent",
          ),
        );
        assertChainPack(mcpPack);

        const tightHttpPack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId: kbA,
            scenario: richPath,
            chain: "callback-sync",
            environment: "prod-east",
            includeShared: true,
            maxTokens: 220,
            trust: "current",
          }),
        );
        expect(tightHttpPack.budget.truncated).toBe(true);
        expect(tightHttpPack.budget.usedTokens).toBeLessThanOrEqual(220);

        const offlineDir = harness.tmpDir("okfkb-livex-local-bundle-");
        for (const p of [
          domainPath,
          syncDoc,
          asyncDoc,
          queryDoc,
          settleDoc,
          secondaryScenePath,
          richPath,
        ]) {
          await Bun.write(
            path.join(offlineDir, p),
            await pageMd(owner, kbA, p),
          );
        }
        await Bun.write(
          path.join(offlineDir, kbB, sharedCapPath),
          await pageMd(owner, kbB, sharedCapPath),
        );
        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-livex-cli-cfg-"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: apiKey,
        });
        const localRun = await runCliAsync(
          [
            "context",
            "--scenario",
            richPath,
            "--chain",
            "callback-sync",
            "--environment",
            "prod-east",
            "--include-shared",
            "--local",
            offlineDir,
            "--trust",
            "current",
            "--json",
          ],
          offlineDir,
          cliEnv,
        );
        expect(localRun.stderr).toBe("");
        expect(localRun.exitCode).toBe(0);
        assertChainPack(
          S.ContextPackResponseSchema.parse(JSON.parse(localRun.stdout)),
        );

        const localTight = await runCliAsync(
          [
            "context",
            "--scenario",
            richPath,
            "--chain",
            "callback-sync",
            "--environment",
            "prod-east",
            "--include-shared",
            "--local",
            offlineDir,
            "--max-tokens",
            "220",
            "--trust",
            "current",
            "--json",
          ],
          offlineDir,
          cliEnv,
        );
        expect(localTight.exitCode).toBe(0);
        const localTightPack = S.ContextPackResponseSchema.parse(
          JSON.parse(localTight.stdout),
        );
        expect(localTightPack.budget.truncated).toBe(true);
        expect(localTightPack.budget.usedTokens).toBeLessThanOrEqual(220);

        const openedMcp = S.VerificationLedgerSchema.parse(
          await api.mcpTool(
            "kb_ledger_open",
            {
              kbId: kbA,
              taskKey: "refund-callback-gray-check",
              scenarioPath: richPath,
              environment: "prod-east",
            },
            "?profile=agent",
          ),
        );
        expect(openedMcp.status).toBe("open");
        expect(openedMcp.environment).toBe("prod-east");

        const reopenedHttp = S.VerificationLedgerSchema.parse(
          await api.post(
            kb(kbA, "/ledgers"),
            {
              taskKey: "refund-callback-gray-check",
              scenarioPath: richPath,
              environment: "prod-east",
            },
            201,
          ),
        );
        expect(reopenedHttp.id).toBe(openedMcp.id);

        const visit1 = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "mark_visited",
              targetKind: "resource",
              target: `${refundRepoUri}@${refundSha}/src/callback-router.ts`,
            },
            "?profile=agent",
          ),
        );
        expect(visit1.deduplicated).toBe(false);

        const visit2 = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "mark_visited",
              targetKind: "resource",
              target: `${refundRepoUri}@${refundSha}/src/callback-router.ts`,
            },
            "?profile=agent",
          ),
        );
        expect(visit2.deduplicated).toBe(true);

        const confirmed = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "confirm_fact",
              statement:
                "gray_refund_v2 is enabled for prod-east refund callback",
              chainId: "callback-sync",
              resource: `${refundRepoUri}@${refundSha}/config/prod-east.json`,
              revision: refundSha,
              lineRange: "L1-L8",
              environment: "prod-east",
            },
            "?profile=agent",
          ),
        );
        expect(confirmed.ledger.confirmedFacts).toHaveLength(1);
        expect(confirmed.ledger.confirmedFacts[0]?.revision).toBe(refundSha);
        expect(confirmed.stopRecommended).toBe(false);

        const leadRes = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "add_lead",
              statement:
                "onUnregisteredRefundAudit subscribes to refund.completed",
              chainId: "async-retry",
              resource: `${refundRepoUri}@${refundSha}/src/unregistered-audit-consumer.ts`,
            },
            "?profile=agent",
          ),
        );
        expect(leadRes.ledger.unconfirmedLeads).toHaveLength(1);

        const excludedRes = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "exclude_path",
              chainId: "active-query",
              path: queryDoc,
              reason: "同步回调已实时到达，不触发超时主动查单路径",
              evidenceRef: `${refundRepoUri}@${refundSha}/src/callback-router.ts#L6-L9`,
            },
            "?profile=agent",
          ),
        );
        expect(excludedRes.ledger.excludedPaths).toHaveLength(1);

        const conflictRes = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "confirm_fact",
              statement:
                "gray_refund_v2 is disabled for prod-east refund callback",
              chainId: "callback-sync",
              resource: `${refundRepoUri}@${refundSha}/config/prod-east.json`,
              revision: refundSha,
              environment: "prod-east",
            },
            "?profile=agent",
          ),
        );
        expect(conflictRes.stopRecommended).toBe(true);
        expect(conflictRes.ledger.stopRecommended).toBe(true);
        expect(conflictRes.ledger.contradictions.length).toBeGreaterThanOrEqual(
          1,
        );

        const gapRes = S.LedgerEventResponseSchema.parse(
          await api.mcpTool(
            "kb_ledger_record",
            {
              kbId: kbA,
              ledgerId: openedMcp.id,
              op: "report_gap",
              question:
                "prod-east 灰度开关在配置中心和 Git 仓库中的实际生效优先级是什么？",
              scope: "gray_refund_v2 config precedence",
            },
            "?profile=agent",
          ),
        );
        expect(gapRes.createdRequestId).toBeTruthy();
        expect(gapRes.ledger.gapRequestIds).toContain(gapRes.createdRequestId!);
        expect(gapRes.ledger.status).toBe("gap_reported");

        const allReqs = recs(
          (await owner.get(kb(kbA, "/requests?scope=team"))).items,
        );
        expect(allReqs.some((r) => r.id === gapRes.createdRequestId)).toBe(
          true,
        );

        const fetchedMcp = S.VerificationLedgerSchema.parse(
          await api.mcpTool(
            "kb_ledger_get",
            { kbId: kbA, ledgerId: openedMcp.id },
            "?profile=read",
          ),
        );
        expect(fetchedMcp.id).toBe(openedMcp.id);
        expect(fetchedMcp.confirmedFacts.length).toBeGreaterThanOrEqual(2);
        expect(fetchedMcp.unconfirmedLeads).toHaveLength(1);
        expect(fetchedMcp.excludedPaths).toHaveLength(1);
        expect(fetchedMcp.contradictions.length).toBeGreaterThanOrEqual(1);
        expect(fetchedMcp.gapRequestIds).toContain(gapRes.createdRequestId!);

        const listHttp = S.LedgerListResponseSchema.parse(
          await api.get(kb(kbA, "/ledgers?taskKey=refund-callback-gray-check")),
        );
        expect(listHttp.items.some((l) => l.id === openedMcp.id)).toBe(true);

        const finalized = S.LedgerEventResponseSchema.parse(
          await api.post(kb(kbA, `/ledgers/${openedMcp.id}/events`), {
            op: "finalize",
            note: "Blocked on contradiction and gap request",
          }),
        );
        expect(finalized.ledger.status).toBe("blocked");
        expect(finalized.stopRecommended).toBe(true);

        const initDir = harness.tmpDir("okfkb-livex-init-");
        const initRun = await runCliAsync(
          ["init", "--kb", kbA, "--dry-run", "--json"],
          initDir,
          cliEnv,
        );
        expect(initRun.exitCode).toBe(0);
        const initJson = JSON.parse(initRun.stdout) as Rec;
        const files = recs(initJson.files);
        const agentsFile = files.find((f) =>
          String(f.path).endsWith("AGENTS.md"),
        );
        const skillFile = files.find((f) =>
          String(f.path).endsWith("SKILL.md"),
        );
        expect(agentsFile).toBeDefined();
        expect(skillFile).toBeDefined();
        for (const content of [
          String(agentsFile?.content ?? ""),
          String(skillFile?.content ?? ""),
        ]) {
          expect(content).toContain("kb_ledger_open");
          expect(content).toContain("kb_ledger_record");
          expect(content).toContain("kb_ledger_get");
          expect(content).toContain("deduplicated: true");
          expect(content).toContain("record_contradiction");
          expect(content).toContain("stopRecommended: true");
          expect(content).toContain("report_gap");
          expect(content).toContain("scenariosOnly=true");
          expect(content).toContain("includeShared=true");
        }
      },
    );

    test(
      "offline CLI resolves cross-KB sub-scenarios under --trust current, warns on missing cross-KB exports, and never emits stale_after (undefined) under --trust all",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Offline CrossKB Caller KB");
        const kbB = await mkKb(owner, "Offline CrossKB Target KB");

        const riskDoc = "docs/risk-policy.md";
        await seed(
          owner,
          kbB,
          riskDoc,
          mdDoc(
            "Reference",
            "反欺诈风控拦截规则",
            "Cross-KB risk control rule.",
            "## 拦截阈值\n\nCROSSKB-SUB-STEP-RULE-7711: 单笔大额支付超过风控阈值必须二次核验。",
          ),
        );
        await owner.post(kb(kbB, "/pages/verify"), { page: riskDoc });

        const domainB = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/domains"), {
                title: "风控域",
                owner: "安全风控组",
                body: "## 业务边界\n\nCROSSKB-SUB-DOMAIN-BOUNDARY-7712: 仅负责实时反欺诈拦截，不处理账务清算。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: domainB,
          publish: true,
        });

        const subSceneB = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "反欺诈拦截校验",
                domain: domainB,
                owner: "安全风控组",
                body: "CROSSKB-SUB-SCENARIO-RULE-7713: 大额支付前必须完成设备指纹与黑名单校验。\n\n## 执行细则\n\n命中高风险规则直接拒绝。",
                steps: [{ action: "核对风控拦截阈值", page: riskDoc }],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: subSceneB,
          publish: true,
        });

        const kbBCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbB, "/scenarios")),
        );
        expect(kbBCatalog.items.find((i) => i.path === subSceneB)?.state).toBe(
          "ready",
        );

        const checkoutDoc = "docs/checkout-entry.md";
        await seed(
          owner,
          kbA,
          checkoutDoc,
          mdDoc(
            "Reference",
            "大额支付收单入口",
            "Checkout entry specification.",
            "## 收单校验\n\nCALLER-CHECKOUT-STEP-7714: 收单前先校验商户状态再发起风控核验。",
          ),
        );
        await owner.post(kb(kbA, "/pages/verify"), { page: checkoutDoc });

        const domainA = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "交易结算域",
                owner: "交易核心组",
                body: "## 业务边界\n\nCALLER-DOMAIN-BOUNDARY-7715: 负责交易收单编排与风控串联。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainA,
          publish: true,
        });

        const sceneA = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "大额支付风控核验",
                domain: domainA,
                owner: "交易核心组",
                body: "CALLER-SCENARIO-INTRO-7716: 交易收单必须同步串联跨库反欺诈子场景。\n\n## 编排说明\n\n风控不通过则阻断支付。",
                steps: [
                  { action: "核对收单入口规范", page: checkoutDoc },
                  {
                    action: "调用跨库反欺诈拦截校验子场景",
                    page: subSceneB,
                    refKind: "scenario",
                    refKbId: kbB,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-sub-risk",
                    kind: "scenario",
                    kbId: kbB,
                    page: subSceneB,
                    role: "跨库调用反欺诈拦截校验子场景",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: sceneA,
          publish: true,
        });

        const kbACatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbA, "/scenarios")),
        );
        expect(kbACatalog.items.find((i) => i.path === sceneA)?.state).toBe(
          "ready",
        );

        const onlinePack = S.ContextPackResponseSchema.parse(
          await api.post("/api/v1/context/pack", {
            kbId: kbA,
            scenario: sceneA,
            trust: "current",
            includeShared: true,
            expandDependencies: true,
          }),
        );
        expect(
          onlinePack.sharedDependencies?.find(
            (d) => d.kbId === kbB && d.page === subSceneB,
          )?.included,
        ).toBe(true);
        expect(onlinePack.packedMarkdown).toContain(
          "CROSSKB-SUB-SCENARIO-RULE-7713",
        );

        const exportA = recs((await owner.get(kb(kbA, "/export/okf"))).files);
        const exportB = recs((await owner.get(kb(kbB, "/export/okf"))).files);
        const bundleWithB = harness.tmpDir("okfkb-livex-crosskb-full-");
        const bundleOnlyA = harness.tmpDir("okfkb-livex-crosskb-only-a-");
        for (const f of exportA) {
          const p = String(f.path);
          const content = String(f.content);
          await Bun.write(path.join(bundleWithB, p), content);
          await Bun.write(path.join(bundleOnlyA, p), content);
        }
        for (const f of exportB) {
          await Bun.write(
            path.join(bundleWithB, kbB, String(f.path)),
            String(f.content),
          );
        }

        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-livex-crosskb-cli-"),
        });

        const fullRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleWithB,
            "--scenario",
            sceneA,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleWithB,
          cliEnv,
        );
        expect(fullRun.stderr).toBe("");
        expect(fullRun.exitCode).toBe(0);
        const fullPack = S.ContextPackResponseSchema.parse(
          JSON.parse(fullRun.stdout),
        );
        expect(
          fullPack.sharedDependencies?.find(
            (d) => d.kbId === kbB && d.page === subSceneB,
          )?.included,
        ).toBe(true);
        expect(
          fullPack.matchedPages.some(
            (p) =>
              p.kbId === kbB && p.page === subSceneB && p.sections.length > 0,
          ),
        ).toBe(true);
        expect(fullPack.packedMarkdown).toContain("CALLER-SCENARIO-INTRO-7716");
        expect(fullPack.packedMarkdown).toContain(
          "CALLER-DOMAIN-BOUNDARY-7715",
        );
        expect(fullPack.packedMarkdown).toContain("CALLER-CHECKOUT-STEP-7714");
        expect(fullPack.packedMarkdown).toContain(
          "CROSSKB-SUB-SCENARIO-RULE-7713",
        );
        expect(fullPack.packedMarkdown).toContain(
          "CROSSKB-SUB-DOMAIN-BOUNDARY-7712",
        );
        expect(fullPack.packedMarkdown).toContain("CROSSKB-SUB-STEP-RULE-7711");
        expect(fullPack.warnings.some((w) => w.includes("stale_after"))).toBe(
          false,
        );

        const onlyACurrentRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleOnlyA,
            "--scenario",
            sceneA,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleOnlyA,
          cliEnv,
        );
        expect(onlyACurrentRun.stderr).toBe("");
        expect(onlyACurrentRun.exitCode).toBe(0);
        const onlyACurrentPack = S.ContextPackResponseSchema.parse(
          JSON.parse(onlyACurrentRun.stdout),
        );
        expect(onlyACurrentPack.matchedPages).toEqual([]);
        expect(
          onlyACurrentPack.warnings.some((w) =>
            w.includes(`${kbB}/${subSceneB}`),
          ),
        ).toBe(true);
        expect(
          onlyACurrentPack.warnings.some((w) =>
            w.includes("No matching scenario in the selected scope"),
          ),
        ).toBe(false);

        const onlyAAllRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleOnlyA,
            "--scenario",
            sceneA,
            "--trust",
            "all",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleOnlyA,
          cliEnv,
        );
        expect(onlyAAllRun.stderr).toBe("");
        expect(onlyAAllRun.exitCode).toBe(0);
        const onlyAAllPack = S.ContextPackResponseSchema.parse(
          JSON.parse(onlyAAllRun.stdout),
        );
        expect(onlyAAllPack.scenario?.state).toBe("review");
        expect(
          onlyAAllPack.warnings.some((w) => w.includes("stale_after")),
        ).toBe(false);
        expect(onlyAAllPack.warnings.some((w) => w.includes("undefined"))).toBe(
          false,
        );
        expect(
          onlyAAllPack.warnings.some(
            (w) => w.includes("dependency") || w.includes("shared"),
          ),
        ).toBe(true);
        expect(
          onlyAAllPack.warnings.some((w) => w.includes(`${kbB}/${subSceneB}`)),
        ).toBe(true);

        const bundleExpired = harness.tmpDir("okfkb-livex-expired-stale-");
        for (const f of exportA) {
          const p = String(f.path);
          let content = String(f.content);
          if (p === sceneA) {
            content = content.replace(
              /^---\r?\n/u,
              '---\nstale_after: "2020-01-01"\n',
            );
          }
          await Bun.write(path.join(bundleExpired, p), content);
        }
        for (const f of exportB) {
          await Bun.write(
            path.join(bundleExpired, kbB, String(f.path)),
            String(f.content),
          );
        }
        const expiredRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleExpired,
            "--scenario",
            sceneA,
            "--trust",
            "all",
            "--json",
          ],
          bundleExpired,
          cliEnv,
        );
        expect(expiredRun.stderr).toBe("");
        expect(expiredRun.exitCode).toBe(0);
        const expiredPack = S.ContextPackResponseSchema.parse(
          JSON.parse(expiredRun.stdout),
        );
        expect(
          expiredPack.warnings.some((w) =>
            w.includes("stale_after (2020-01-01) has passed."),
          ),
        ).toBe(true);
      },
    );

    test(
      "offline CLI resolves root KB back-references by real kbId without duplicates and surfaces exact nested 2-hop missing cross-KB dependencies",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Offline BackRef Root KB");
        const kbB = await mkKb(owner, "Offline BackRef Middle KB");
        const kbC = await mkKb(owner, "Offline 2Hop Leaf KB");

        const backRefRuleDoc = "docs/root-shared-rule.md";
        const sharedCommonDoc = "docs/root-common-rule.md";
        await seed(
          owner,
          kbA,
          backRefRuleDoc,
          `---\ntype: Reference\ntitle: 根库跨库回指共享规范\ndescription: Root KB shared rule referenced back by sub-bundle.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\n---\n\n# 根库跨库回指共享规范\n\n## 回指规则\n\nROOT-BACKREF-RULE-8801: 子库风控命中复审时必须回调根库清算白名单规则。\n`,
        );
        await seed(
          owner,
          kbA,
          sharedCommonDoc,
          mdDoc(
            "Reference",
            "根库公共风控基线",
            "Shared common baseline rule in root KB.",
            "## 基线说明\n\nROOT-COMMON-DEDUP-8802: 根库与子库同时引用时离线打包不得重复展开。",
          ),
        );
        await owner.post(kb(kbA, "/pages/verify"), { page: backRefRuleDoc });
        await owner.post(kb(kbA, "/pages/verify"), { page: sharedCommonDoc });

        const domainA = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "根库收单编排域",
                owner: "收单架构组",
                body: "## 业务边界\n\nROOT-BACKREF-DOMAIN-8803: 负责主链路编排与跨库子场景协同。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainA,
          publish: true,
        });

        const leafDocC = "docs/leaf-compliance-c.md";
        const collisionPolicyDoc = "docs/policy.md";
        await seed(
          owner,
          kbC,
          leafDocC,
          `---\ntype: Reference\ntitle: 三级监管合规校验规范\ndescription: Third-KB compliance check.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\n---\n\n# 三级监管合规校验规范\n\n## 合规规则\n\nLEAF-KB-C-RULE-8804: 跨境大额交易必须通过二级下游监管黑名单校验。\n`,
        );
        await owner.post(kb(kbC, "/pages/verify"), { page: leafDocC });
        await seed(
          owner,
          kbC,
          collisionPolicyDoc,
          `---\ntype: Reference\ntitle: 同名路径风控政策\ndescription: Cross-KB policy document sharing relative path with root KB.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\n---\n\n# 同名路径风控政策\n\n## 政策要求\n\nCOLLISION-POLICY-SHARED-8810: 三级风控政策必须按目标知识库隔离校验，严禁被根库同名路径误匹配。\n`,
        );
        await owner.post(kb(kbC, "/pages/verify"), {
          page: collisionPolicyDoc,
        });
        const identicalPolicyMd = await pageMd(owner, kbC, collisionPolicyDoc);
        await seed(owner, kbA, collisionPolicyDoc, identicalPolicyMd);

        const domainB = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/domains"), {
                title: "子库反欺诈核验域",
                owner: "风控平台组",
                body: "## 业务边界\n\nSUB-BACKREF-DOMAIN-8805: 承接跨库风控子场景并回指根库白名单。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: domainB,
          publish: true,
        });

        const subSceneBackRef = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "跨库回指白名单校验",
                domain: domainB,
                owner: "风控平台组",
                body: "SUB-BACKREF-SCENARIO-8806: 反欺诈复审需回指根库白名单与公共基线。\n\n## 执行步骤\n\n校验通过后放行。",
                steps: [
                  {
                    action: "回指根库共享白名单规范",
                    page: backRefRuleDoc,
                    refKind: "shared_capability",
                    refKbId: kbA,
                    direction: "calls",
                  },
                  {
                    action: "回指根库公共基线",
                    page: sharedCommonDoc,
                    refKbId: kbA,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-root-backref",
                    kind: "shared_capability",
                    kbId: kbA,
                    page: backRefRuleDoc,
                    role: "回指根库白名单规范",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: subSceneBackRef,
          publish: true,
        });

        const subSceneTwoHop = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "跨境二级合规校验",
                domain: domainB,
                owner: "风控平台组",
                body: "SUB-TWOHOP-SCENARIO-8807: 跨境交易需同时回指根库规范并校验三级合规库。\n\n## 执行步骤\n\n三级合规缺失时必须阻断。",
                steps: [
                  {
                    action: "回指根库共享白名单规范",
                    page: backRefRuleDoc,
                    refKind: "shared_capability",
                    refKbId: kbA,
                    direction: "calls",
                  },
                  {
                    action: "调用三级监管合规校验",
                    page: leafDocC,
                    refKind: "shared_capability",
                    refKbId: kbC,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-leaf-c",
                    kind: "shared_capability",
                    kbId: kbC,
                    page: leafDocC,
                    role: "二级跨库三级监管合规依赖",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: subSceneTwoHop,
          publish: true,
        });

        const subSceneCollision = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "同名路径跨库政策校验",
                domain: domainB,
                owner: "风控平台组",
                body: "SUB-COLLISION-SCENARIO-8812: 仅依赖未导出三级库的同名路径政策文档。\n\n## 执行步骤\n\n三级库缺失时严禁回退到根库同名文档。",
                steps: [
                  {
                    action: "调用三级库同名风控政策",
                    page: collisionPolicyDoc,
                    refKind: "shared_capability",
                    refKbId: kbC,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-collision-c-policy",
                    kind: "shared_capability",
                    kbId: kbC,
                    page: collisionPolicyDoc,
                    role: "三级库同名路径风控政策依赖",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: subSceneCollision,
          publish: true,
        });

        const kbBCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbB, "/scenarios")),
        );
        expect(
          kbBCatalog.items.find((i) => i.path === subSceneBackRef)?.state,
        ).toBe("ready");
        expect(
          kbBCatalog.items.find((i) => i.path === subSceneTwoHop)?.state,
        ).toBe("ready");
        expect(
          kbBCatalog.items.find((i) => i.path === subSceneCollision)?.state,
        ).toBe("ready");

        const sceneBackRef = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "大额收单回指联调",
                domain: domainA,
                owner: "收单架构组",
                body: "ROOT-SCENE-BACKREF-8808: 主链路调用子库风控并由子库回指根库规则。\n\n## 编排说明\n\n全链路实时校验。",
                steps: [
                  { action: "核对根库公共基线", page: sharedCommonDoc },
                  {
                    action: "调用跨库回指子场景",
                    page: subSceneBackRef,
                    refKind: "scenario",
                    refKbId: kbB,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-b-backref",
                    kind: "scenario",
                    kbId: kbB,
                    page: subSceneBackRef,
                    role: "调用回指根库的子场景",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: sceneBackRef,
          publish: true,
        });

        const sceneTwoHop = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "跨境收单三级合规校验",
                domain: domainA,
                owner: "收单架构组",
                body: "ROOT-SCENE-TWOHOP-8809: 主链路通过子库串联三级监管合规校验。\n\n## 编排说明\n\n任一跨库依赖缺失需提示导出目标知识库。",
                steps: [
                  {
                    action: "调用跨境二级合规子场景",
                    page: subSceneTwoHop,
                    refKind: "scenario",
                    refKbId: kbB,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-b-twohop",
                    kind: "scenario",
                    kbId: kbB,
                    page: subSceneTwoHop,
                    role: "调用三级监管合规子场景",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: sceneTwoHop,
          publish: true,
        });

        const sceneCollision = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "收单同名政策隔离校验",
                domain: domainA,
                owner: "收单架构组",
                body: "ROOT-SCENE-COLLISION-8813: 通过子库引用三级库同名政策，验证未导出三级库绝不会被别名到根库。\n\n## 编排说明\n\n未导出三级库时必须报缺库告警。",
                steps: [
                  {
                    action: "调用同名路径跨库政策子场景",
                    page: subSceneCollision,
                    refKind: "scenario",
                    refKbId: kbB,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-b-collision",
                    kind: "scenario",
                    kbId: kbB,
                    page: subSceneCollision,
                    role: "调用同名路径跨库政策子场景",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: sceneCollision,
          publish: true,
        });

        const exportA = recs((await owner.get(kb(kbA, "/export/okf"))).files);
        const exportB = recs((await owner.get(kb(kbB, "/export/okf"))).files);
        const exportC = recs((await owner.get(kb(kbC, "/export/okf"))).files);

        const exportedIndexA = String(
          exportA.find((f) => f.path === "index.md")?.content ?? "",
        );
        expect(exportedIndexA).toContain(`x-okfkb-kb-id: "${kbA}"`);
        const exportedPolicyA = String(
          exportA.find((f) => f.path === collisionPolicyDoc)?.content ?? "",
        );
        const exportedPolicyC = String(
          exportC.find((f) => f.path === collisionPolicyDoc)?.content ?? "",
        );
        expect(exportedPolicyA).toBe(exportedPolicyC);
        const differingPolicyA = exportedPolicyA.replace(
          "COLLISION-POLICY-SHARED-8810",
          "ROOT-A-DIFFERING-POLICY-8811",
        );
        expect(differingPolicyA).not.toBe(exportedPolicyC);

        const stripRootKbMeta = (md: string) =>
          md.replace(/^x-okfkb-kb-id:[^\r\n]*\r?\n/mu, "");

        const bundleAB = harness.tmpDir("okfkb-livex-backref-ab-");
        const bundleABNoMeta = harness.tmpDir("okfkb-livex-backref-no-meta-");
        const bundleABWithIndexMeta = harness.tmpDir(
          "okfkb-livex-backref-index-meta-",
        );
        const bundleABDiffPolicy = harness.tmpDir(
          "okfkb-livex-collision-diff-",
        );
        const bundleABDiffPolicyNoMeta = harness.tmpDir(
          "okfkb-livex-collision-diff-no-meta-",
        );
        const bundleABC = harness.tmpDir("okfkb-livex-backref-abc-");

        for (const f of exportA) {
          const p = String(f.path);
          const content = String(f.content);
          const noMeta = p === "index.md" ? stripRootKbMeta(content) : content;
          const withKbIdMeta =
            p === "index.md"
              ? noMeta.replace(/^---\r?\n/u, `---\nkb_id: "${kbA}"\n`)
              : content;
          const diffContent =
            p === collisionPolicyDoc ? differingPolicyA : content;
          const diffNoMeta =
            p === collisionPolicyDoc ? differingPolicyA : noMeta;
          await Bun.write(path.join(bundleAB, p), content);
          await Bun.write(path.join(bundleABNoMeta, p), noMeta);
          await Bun.write(path.join(bundleABWithIndexMeta, p), withKbIdMeta);
          await Bun.write(path.join(bundleABDiffPolicy, p), diffContent);
          await Bun.write(path.join(bundleABDiffPolicyNoMeta, p), diffNoMeta);
          await Bun.write(path.join(bundleABC, p), content);
        }
        for (const f of exportB) {
          const p = String(f.path);
          const content = String(f.content);
          await Bun.write(path.join(bundleAB, kbB, p), content);
          await Bun.write(path.join(bundleABNoMeta, kbB, p), content);
          await Bun.write(path.join(bundleABWithIndexMeta, kbB, p), content);
          await Bun.write(path.join(bundleABDiffPolicy, kbB, p), content);
          await Bun.write(path.join(bundleABDiffPolicyNoMeta, kbB, p), content);
          await Bun.write(path.join(bundleABC, kbB, p), content);
        }
        for (const f of exportC) {
          await Bun.write(
            path.join(bundleABC, kbC, String(f.path)),
            String(f.content),
          );
        }

        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-livex-backref-cli-"),
        });

        const assertBackRefPack = (pack: S.ContextPackResponse) => {
          expect(pack.scenario?.state).toBe("ready");
          expect(
            pack.sharedDependencies?.find(
              (d) => d.kbId === kbB && d.page === subSceneBackRef,
            )?.included,
          ).toBe(true);
          expect(
            pack.matchedPages.filter((p) => p.page === backRefRuleDoc),
          ).toHaveLength(1);
          expect(
            pack.matchedPages.filter((p) => p.page === sharedCommonDoc),
          ).toHaveLength(1);
          expect(pack.packedMarkdown).toContain("ROOT-SCENE-BACKREF-8808");
          expect(pack.packedMarkdown).toContain("SUB-BACKREF-SCENARIO-8806");
          expect(pack.packedMarkdown).toContain("ROOT-BACKREF-RULE-8801");
          expect(pack.packedMarkdown).toContain("ROOT-COMMON-DEDUP-8802");
          expect(
            pack.warnings.some(
              (w) =>
                w.includes("[excluded:cross-kb]") ||
                w.includes("[missing:cross-kb]"),
            ),
          ).toBe(false);
        };

        const exportedMetaRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleAB,
            "--scenario",
            sceneBackRef,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleAB,
          cliEnv,
        );
        expect(exportedMetaRun.stderr).toBe("");
        expect(exportedMetaRun.exitCode).toBe(0);
        assertBackRefPack(
          S.ContextPackResponseSchema.parse(JSON.parse(exportedMetaRun.stdout)),
        );

        const noMetaWithoutKbRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleABNoMeta,
            "--scenario",
            sceneBackRef,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleABNoMeta,
          cliEnv,
        );
        expect(noMetaWithoutKbRun.stderr).toBe("");
        expect(noMetaWithoutKbRun.exitCode).toBe(0);
        const noMetaWithoutKbPack = S.ContextPackResponseSchema.parse(
          JSON.parse(noMetaWithoutKbRun.stdout),
        );
        expect(
          noMetaWithoutKbPack.warnings.some(
            (w) =>
              w.includes("[missing:cross-kb]") &&
              w.includes(`${kbA}/${backRefRuleDoc}`),
          ),
        ).toBe(true);

        const explicitKbRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleABNoMeta,
            "--kb",
            kbA,
            "--scenario",
            sceneBackRef,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleABNoMeta,
          cliEnv,
        );
        expect(explicitKbRun.stderr).toBe("");
        expect(explicitKbRun.exitCode).toBe(0);
        assertBackRefPack(
          S.ContextPackResponseSchema.parse(JSON.parse(explicitKbRun.stdout)),
        );

        const indexMetaRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleABWithIndexMeta,
            "--scenario",
            sceneBackRef,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleABWithIndexMeta,
          cliEnv,
        );
        expect(indexMetaRun.stderr).toBe("");
        expect(indexMetaRun.exitCode).toBe(0);
        assertBackRefPack(
          S.ContextPackResponseSchema.parse(JSON.parse(indexMetaRun.stdout)),
        );

        const assertCollisionMissing = async (
          bundleDir: string,
          trust: "current" | "all",
        ) => {
          const run = await runCliAsync(
            [
              "context",
              "--local",
              bundleDir,
              "--scenario",
              sceneCollision,
              "--trust",
              trust,
              "--include-shared",
              "--expand-dependencies",
              "--json",
            ],
            bundleDir,
            cliEnv,
          );
          expect(run.stderr).toBe("");
          expect(run.exitCode).toBe(0);
          const pack = S.ContextPackResponseSchema.parse(
            JSON.parse(run.stdout),
          );
          expect(
            pack.matchedPages.some((p) => p.page === collisionPolicyDoc),
          ).toBe(false);
          expect(pack.packedMarkdown).not.toContain(
            "COLLISION-POLICY-SHARED-8810",
          );
          expect(pack.packedMarkdown).not.toContain(
            "ROOT-A-DIFFERING-POLICY-8811",
          );
          expect(
            pack.warnings.some(
              (w) =>
                w.includes("[missing:cross-kb]") &&
                w.includes(`${kbC}/${collisionPolicyDoc}`),
            ),
          ).toBe(true);
          if (trust === "current") {
            expect(
              pack.warnings.some(
                (w) =>
                  w.includes("[excluded:cross-kb]") &&
                  w.includes(`${kbB}/${subSceneCollision}`),
              ),
            ).toBe(true);
            expect(
              pack.sharedDependencies?.find(
                (d) => d.kbId === kbB && d.page === subSceneCollision,
              )?.included,
            ).toBe(false);
          }
        };

        for (const dir of [
          bundleAB,
          bundleABNoMeta,
          bundleABDiffPolicy,
          bundleABDiffPolicyNoMeta,
        ]) {
          await assertCollisionMissing(dir, "current");
          await assertCollisionMissing(dir, "all");
        }

        const collisionFullRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleABC,
            "--scenario",
            sceneCollision,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleABC,
          cliEnv,
        );
        expect(collisionFullRun.stderr).toBe("");
        expect(collisionFullRun.exitCode).toBe(0);
        const collisionFullPack = S.ContextPackResponseSchema.parse(
          JSON.parse(collisionFullRun.stdout),
        );
        expect(
          collisionFullPack.matchedPages.some(
            (p) => p.kbId === kbC && p.page === collisionPolicyDoc,
          ),
        ).toBe(true);
        expect(collisionFullPack.packedMarkdown).toContain(
          "COLLISION-POLICY-SHARED-8810",
        );
        expect(
          collisionFullPack.warnings.some(
            (w) =>
              w.includes("[excluded:cross-kb]") ||
              w.includes("[missing:cross-kb]"),
          ),
        ).toBe(false);

        const twoHopCurrentRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleAB,
            "--scenario",
            sceneTwoHop,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleAB,
          cliEnv,
        );
        expect(twoHopCurrentRun.stderr).toBe("");
        expect(twoHopCurrentRun.exitCode).toBe(0);
        const twoHopCurrentPack = S.ContextPackResponseSchema.parse(
          JSON.parse(twoHopCurrentRun.stdout),
        );
        expect(
          twoHopCurrentPack.warnings.some(
            (w) =>
              w.includes("[excluded:cross-kb]") &&
              w.includes(`${kbB}/${subSceneTwoHop}`),
          ),
        ).toBe(true);
        expect(
          twoHopCurrentPack.warnings.some(
            (w) =>
              w.includes("[missing:cross-kb]") &&
              w.includes(`${kbC}/${leafDocC}`),
          ),
        ).toBe(true);
        expect(
          twoHopCurrentPack.warnings.some(
            (w) =>
              w.includes("[missing:cross-kb]") &&
              w.includes(`${kbA}/${backRefRuleDoc}`),
          ),
        ).toBe(false);

        const twoHopAllRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleAB,
            "--scenario",
            sceneTwoHop,
            "--trust",
            "all",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleAB,
          cliEnv,
        );
        expect(twoHopAllRun.stderr).toBe("");
        expect(twoHopAllRun.exitCode).toBe(0);
        const twoHopAllPack = S.ContextPackResponseSchema.parse(
          JSON.parse(twoHopAllRun.stdout),
        );
        expect(
          twoHopAllPack.warnings.some(
            (w) =>
              w.includes("[missing:cross-kb]") &&
              w.includes(`${kbC}/${leafDocC}`),
          ),
        ).toBe(true);

        const twoHopFullRun = await runCliAsync(
          [
            "context",
            "--local",
            bundleABC,
            "--scenario",
            sceneTwoHop,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleABC,
          cliEnv,
        );
        expect(twoHopFullRun.stderr).toBe("");
        expect(twoHopFullRun.exitCode).toBe(0);
        const twoHopFullPack = S.ContextPackResponseSchema.parse(
          JSON.parse(twoHopFullRun.stdout),
        );
        expect(twoHopFullPack.packedMarkdown).toContain("LEAF-KB-C-RULE-8804");
        expect(twoHopFullPack.packedMarkdown).toContain(
          "ROOT-BACKREF-RULE-8801",
        );
        expect(
          twoHopFullPack.warnings.some(
            (w) =>
              w.includes("[excluded:cross-kb]") ||
              w.includes("[missing:cross-kb]"),
          ),
        ).toBe(false);
      },
    );

    test(
      "re-exporting an imported KB overwrites x-okfkb-kb-id with the current KB ID and prevents offline cross-KB aliasing",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Reexport Source KB A");
        const kbB = await mkKb(owner, "Reexport Target KB B");
        const sharedPolicyDoc = "docs/shared-policy.md";

        await seed(
          owner,
          kbA,
          sharedPolicyDoc,
          `---\ntype: Reference\ntitle: 跨库共享合规政策\ndescription: Shared policy exported from KB A and imported into KB B.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\n---\n\n# 跨库共享合规政策\n\n## 政策要求\n\nREEXPORT-ISOLATION-POLICY-9901: 导入后的子库重新导出必须写入当前库 ID，严禁将来源库别名为当前库。\n`,
        );
        await owner.post(kb(kbA, "/pages/verify"), { page: sharedPolicyDoc });

        const exportA = recs((await owner.get(kb(kbA, "/export/okf"))).files);
        const indexA = String(
          exportA.find((f) => f.path === "index.md")?.content ?? "",
        );
        expect(indexA).toContain(`x-okfkb-kb-id: "${kbA}"`);

        await owner.post(kb(kbB, "/import/okf"), {
          files: exportA.map((f) => ({
            path: String(f.path),
            content: String(f.content),
          })),
        });

        const domainB = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/domains"), {
                title: "重导出隔离校验域",
                owner: "平台架构组",
                body: "## 业务边界\n\nREEXPORT-DOMAIN-9902: 校验导入再导出后的知识库隔离。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: domainB,
          publish: true,
        });

        const sceneB = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "跨库引用来源库同名政策",
                domain: domainB,
                owner: "平台架构组",
                body: "REEXPORT-SCENE-9903: 当前库 B 虽导入了同名同内容文档，但仍显式引用来源库 A。\n\n## 编排说明\n\n未导出库 A 时必须报跨库缺失告警。",
                steps: [
                  {
                    action: "调用来源库 A 共享合规政策",
                    page: sharedPolicyDoc,
                    refKind: "shared_capability",
                    refKbId: kbA,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-kb-a-policy",
                    kind: "shared_capability",
                    kbId: kbA,
                    page: sharedPolicyDoc,
                    role: "引用来源库 A 共享合规政策",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: sceneB,
          publish: true,
        });

        const exportB = recs((await owner.get(kb(kbB, "/export/okf"))).files);
        const indexB = String(
          exportB.find((f) => f.path === "index.md")?.content ?? "",
        );
        expect(indexB).toContain(`x-okfkb-kb-id: "${kbB}"`);
        expect(indexB).not.toContain(`x-okfkb-kb-id: "${kbA}"`);
        expect(
          String(
            exportB.find((f) => f.path === sharedPolicyDoc)?.content ?? "",
          ),
        ).toBe(
          String(
            exportA.find((f) => f.path === sharedPolicyDoc)?.content ?? "",
          ),
        );

        const bundleOnlyB = harness.tmpDir("okfkb-livex-reexport-b-");
        const bundleBWithA = harness.tmpDir("okfkb-livex-reexport-b-with-a-");
        const bundleStaleHeader = harness.tmpDir("okfkb-livex-reexport-stale-");
        for (const f of exportB) {
          const p = String(f.path);
          const content = String(f.content);
          await Bun.write(path.join(bundleOnlyB, p), content);
          await Bun.write(path.join(bundleBWithA, p), content);
          await Bun.write(
            path.join(bundleStaleHeader, p),
            p === "index.md"
              ? content.replace(
                  `x-okfkb-kb-id: "${kbB}"`,
                  `x-okfkb-kb-id: "${kbA}"`,
                )
              : content,
          );
        }
        for (const f of exportA) {
          await Bun.write(
            path.join(bundleBWithA, kbA, String(f.path)),
            String(f.content),
          );
        }

        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-livex-reexport-cli-"),
        });

        const assertNoAliasingMissingA = async (
          bundleDir: string,
          trust: "current" | "all",
          extraArgs: readonly string[] = [],
        ) => {
          const run = await runCliAsync(
            [
              "context",
              "--local",
              bundleDir,
              ...extraArgs,
              "--scenario",
              sceneB,
              "--trust",
              trust,
              "--include-shared",
              "--expand-dependencies",
              "--json",
            ],
            bundleDir,
            cliEnv,
          );
          expect(run.stderr).toBe("");
          expect(run.exitCode).toBe(0);
          const pack = S.ContextPackResponseSchema.parse(
            JSON.parse(run.stdout),
          );
          expect(
            pack.matchedPages.some((p) => p.page === sharedPolicyDoc),
          ).toBe(false);
          expect(pack.packedMarkdown).not.toContain(
            "REEXPORT-ISOLATION-POLICY-9901",
          );
          expect(
            pack.warnings.some(
              (w) =>
                w.includes("[missing:cross-kb]") &&
                w.includes(`${kbA}/${sharedPolicyDoc}`),
            ),
          ).toBe(true);
        };

        await assertNoAliasingMissingA(bundleOnlyB, "current");
        await assertNoAliasingMissingA(bundleOnlyB, "all");
        await assertNoAliasingMissingA(bundleStaleHeader, "current", [
          "--kb",
          kbB,
        ]);

        const withARun = await runCliAsync(
          [
            "context",
            "--local",
            bundleBWithA,
            "--scenario",
            sceneB,
            "--trust",
            "current",
            "--include-shared",
            "--expand-dependencies",
            "--json",
          ],
          bundleBWithA,
          cliEnv,
        );
        expect(withARun.stderr).toBe("");
        expect(withARun.exitCode).toBe(0);
        const withAPack = S.ContextPackResponseSchema.parse(
          JSON.parse(withARun.stdout),
        );
        expect(
          withAPack.matchedPages.some(
            (p) => p.kbId === kbA && p.page === sharedPolicyDoc,
          ),
        ).toBe(true);
        expect(withAPack.packedMarkdown).toContain(
          "REEXPORT-ISOLATION-POLICY-9901",
        );
        expect(
          withAPack.warnings.some(
            (w) =>
              w.includes("[excluded:cross-kb]") ||
              w.includes("[missing:cross-kb]"),
          ),
        ).toBe(false);

        const legacyIndexA = indexA.replace(
          `x-okfkb-kb-id: "${kbA}"`,
          `kb_id: "${kbA}"`,
        );
        await owner.post(kb(kbB, "/import/okf"), {
          files: [{ path: "index.md", content: legacyIndexA }],
          mode: "merge",
        });
        const exportBLegacy = recs(
          (await owner.get(kb(kbB, "/export/okf"))).files,
        );
        const indexBLegacy = String(
          exportBLegacy.find((f) => f.path === "index.md")?.content ?? "",
        );
        expect(indexBLegacy).toContain(`kb_id: "${kbA}"`);
        expect(indexBLegacy).toContain(`x-okfkb-kb-id: "${kbB}"`);
        const bundleBLegacy = harness.tmpDir("okfkb-livex-reexport-legacy-");
        for (const f of exportBLegacy) {
          await Bun.write(
            path.join(bundleBLegacy, String(f.path)),
            String(f.content),
          );
        }
        await assertNoAliasingMissingA(bundleBLegacy, "current");

        const rootBackRefDoc = "docs/kb-b-root-backref.md";
        await seed(
          owner,
          kbB,
          rootBackRefDoc,
          `---\ntype: Reference\ntitle: 当前库 B 根回指共享规则\ndescription: Root KB B rule referenced back from KB A.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\n---\n\n# 当前库 B 根回指共享规则\n\n## 回指规则\n\nREEXPORT-ROOT-BACKREF-9904: 离线 CLI 必须通过有效 YAML 的 index.md 识别当前库 B 为根知识库。\n`,
        );
        await owner.post(kb(kbB, "/pages/verify"), { page: rootBackRefDoc });

        const domainA = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "来源库回指校验域",
                owner: "平台架构组",
                body: "## 业务边界\n\n校验跨库回指到目标库 B。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainA,
          publish: true,
        });

        const backRefSceneA = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "来源库回指目标库根规则",
                domain: domainA,
                owner: "平台架构组",
                body: "## 回指说明\n\n调用目标库 B 根规则。",
                steps: [
                  {
                    action: "调用目标库 B 根回指共享规则",
                    page: rootBackRefDoc,
                    refKind: "shared_capability",
                    refKbId: kbB,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-root-backref-b",
                    kind: "shared_capability",
                    kbId: kbB,
                    page: rootBackRefDoc,
                    role: "回指目标库 B 根规则",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: backRefSceneA,
          publish: true,
        });

        const exportAWithBackRef = recs(
          (await owner.get(kb(kbA, "/export/okf"))).files,
        );

        const sceneBBackRef = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "目标库两跳跨库回指根规则",
                domain: domainB,
                owner: "平台架构组",
                body: "## 回指说明\n\n经来源库 A 场景回指当前根库 B 的共享规则。",
                steps: [
                  {
                    action: "调用来源库 A 回指场景",
                    page: backRefSceneA,
                    refKind: "scenario",
                    refKbId: kbA,
                    direction: "calls",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-kb-a-backref-scene",
                    kind: "scenario",
                    kbId: kbA,
                    page: backRefSceneA,
                    role: "两跳回指根库 B",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: sceneBBackRef,
          publish: true,
        });

        const assertRootBackRefResolves = async (bundleDir: string) => {
          const run = await runCliAsync(
            [
              "context",
              "--local",
              bundleDir,
              "--scenario",
              sceneBBackRef,
              "--trust",
              "current",
              "--include-shared",
              "--expand-dependencies",
              "--json",
            ],
            bundleDir,
            cliEnv,
          );
          expect(run.stderr).toBe("");
          expect(run.exitCode).toBe(0);
          const pack = S.ContextPackResponseSchema.parse(
            JSON.parse(run.stdout),
          );
          expect(pack.matchedPages.some((p) => p.page === rootBackRefDoc)).toBe(
            true,
          );
          expect(pack.packedMarkdown).toContain("REEXPORT-ROOT-BACKREF-9904");
          expect(
            pack.warnings.some(
              (w) =>
                w.includes("[excluded:cross-kb]") ||
                w.includes("[missing:cross-kb]"),
            ),
          ).toBe(false);
        };

        const indexVariants = [
          {
            name: "double-quoted-key",
            content: `---\nokf_version: "0.3"\n# preserve index comment\n"x-okfkb-kb-id": "${kbA}"\n---\n\n# Files\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("# preserve index comment");
              expect(fields.okf_version).toBe("0.3");
            },
          },
          {
            name: "single-quoted-key-bom-crlf",
            content: `\ufeff---\r\nokf_version: "0.3"\r\n'x-okfkb-kb-id': '${kbA}'\r\n---\r\n\r\n# Custom Index\r\n\r\nAuthored index overview.\r\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("\r\n");
              expect(md).toContain("Authored index overview.");
              expect(fields.okf_version).toBe("0.3");
            },
          },
          {
            name: "flow-map-with-quoted-id",
            content: `---\n{ title: "Flow Index With Id", x-precise-decimal: 0.123456789012345678901, "x-okfkb-kb-id": "${kbA}" }\n---\n\n# Custom Index\n\nAuthored index overview.\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain(
                "x-precise-decimal: 0.123456789012345678901",
              );
              expect(md).toContain("Authored index overview.");
              expect(fields.title).toBe("Flow Index With Id");
            },
          },
          {
            name: "flow-map-without-id",
            content: `---\n{ title: "Flow Index Without Id", x-precise-decimal: 0.123456789012345678901 }\n---\n\n# Custom Index\n\nAuthored index overview.\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain(
                "x-precise-decimal: 0.123456789012345678901",
              );
              expect(md).toContain("Authored index overview.");
              expect(fields.title).toBe("Flow Index Without Id");
            },
          },
          {
            name: "empty-flow-map",
            content:
              "---\n{}\n---\n\n# Custom Index\n\nAuthored index overview.\n",
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("Authored index overview.");
              expect(Object.keys(fields)).toEqual(["x-okfkb-kb-id"]);
            },
          },
          {
            name: "int64-and-numeric-scalars",
            content: `---\nokf_version: "0.3"\nx-source-snowflake: 1234567890123456789\nx-neg-snowflake: -9223372036854775808\nx-precise-decimal: 0.123456789012345678901\nx-float-zero: 1.0\nx-float-prec: 1.10\nx-hex-flag: 0x10\nx-okfkb-kb-id: "${kbA}"\n---\n\n# Custom Index\n\nAuthored index overview.\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("x-source-snowflake: 1234567890123456789");
              expect(md).toContain("x-neg-snowflake: -9223372036854775808");
              expect(md).toContain(
                "x-precise-decimal: 0.123456789012345678901",
              );
              expect(md).toContain("x-float-zero: 1.0");
              expect(md).toContain("x-float-prec: 1.10");
              expect(md).toContain("x-hex-flag: 0x10");
              expect(md).toContain("Authored index overview.");
              expect(fields.okf_version).toBe("0.3");
            },
          },
          {
            name: "tagged-with-comment",
            content: `---\nokf_version: "0.3"\nx-okfkb-kb-id: !!str # identity\n  "${kbA}"\nx-precise-decimal: 0.123456789012345678901\n---\n\n# Custom Index\n\nAuthored index overview.\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("# identity");
              expect(md).toContain(
                "x-precise-decimal: 0.123456789012345678901",
              );
              expect(md).not.toContain("0.12345678901234568");
              expect(md).not.toContain("!!str");
              expect(md).toContain("Authored index overview.");
              expect(fields.okf_version).toBe("0.3");
            },
          },
          {
            name: "empty-tagged-with-comment",
            content: `---\nokf_version: "0.3"\nx-okfkb-kb-id:\n  !!null # was null\nx-precise-decimal: 0.123456789012345678901\n---\n\n# Custom Index\n\nAuthored index overview.\n`,
            check: (md: string, fields: Record<string, unknown>) => {
              expect(md).toContain("# was null");
              expect(md).toContain(
                "x-precise-decimal: 0.123456789012345678901",
              );
              expect(md).not.toContain("0.12345678901234568");
              expect(md).not.toContain("!!null");
              expect(md).toContain("Authored index overview.");
              expect(fields.okf_version).toBe("0.3");
            },
          },
        ];

        for (const variant of indexVariants) {
          await owner.post(kb(kbB, "/import/okf"), {
            files: [{ path: "index.md", content: variant.content }],
            mode: "merge",
          });
          const reExportB = recs(
            (await owner.get(kb(kbB, "/export/okf"))).files,
          );
          const reIndexB = String(
            reExportB.find((f) => f.path === "index.md")?.content ?? "",
          );
          const strictParsed = parseYamlFast(
            splitFrontmatter(reIndexB).block ?? "",
            true,
          );
          expect(asRecord(strictParsed)["x-okfkb-kb-id"]).toBe(kbB);
          const fields = parseFrontmatterFields(reIndexB);
          expect(fields).toBeDefined();
          expect(fields?.["x-okfkb-kb-id"]).toBe(kbB);
          expect(readFrontmatterField(reIndexB, "x-okfkb-kb-id")).toBe(kbB);
          expect(reIndexB).not.toContain(kbA);
          variant.check(reIndexB, fields!);

          const onlyDir = harness.tmpDir(
            `okfkb-livex-reexport-${variant.name}-only-`,
          );
          const withADir = harness.tmpDir(
            `okfkb-livex-reexport-${variant.name}-with-a-`,
          );
          for (const f of reExportB) {
            const p = String(f.path);
            const content = String(f.content);
            await Bun.write(path.join(onlyDir, p), content);
            await Bun.write(path.join(withADir, p), content);
          }
          for (const f of exportAWithBackRef) {
            await Bun.write(
              path.join(withADir, kbA, String(f.path)),
              String(f.content),
            );
          }
          await Promise.all([
            assertNoAliasingMissingA(onlyDir, "current"),
            assertRootBackRefResolves(withADir),
          ]);
        }

        for (const dupBlock of [
          `{ x-okfkb-kb-id: "${kbA}", x-okfkb-kb-id: "${kbB}" }`,
          `  { x-okfkb-kb-id: "${kbA}", x-okfkb-kb-id: "${kbB}" }`,
          `x-okfkb-kb-id: "${kbA}"\nx-okfkb-kb-id: "${kbB}"`,
          `  x-okfkb-kb-id: "${kbA}"\n  x-okfkb-kb-id: "${kbB}"`,
          `!!map { x-okfkb-kb-id: "${kbA}", x-okfkb-kb-id: "${kbB}" }`,
          `generated:\n  by: "a"\n  by: "b"`,
          `generated: { by: "a", by: "b" }`,
          `items: [{ a: 1, a: 2 }]`,
        ]) {
          assert.throws(() => parseYamlFast(dupBlock, false), /unique/iu);
          assert.throws(() => parseYamlFast(dupBlock, true), /unique/iu);
          expect(parseFrontmatterBlock(dupBlock)).toBeUndefined();
        }
      },
    );

    test(
      "scenario save preserves legacy single-list, dual-layer fallback, and multi-chain union references while still pruning explicit removals",
      { timeout: 60_000 },
      async () => {
        const kbMain = await mkKb(owner, "Pruning Guard Main KB");
        const kbShared = await mkKb(owner, "Pruning Guard Shared KB");

        const keepGuardPath = "shared/keep-guard.md";
        const dropGuardPath = "shared/drop-guard.md";
        await seed(
          owner,
          kbShared,
          keepGuardPath,
          `---\ntype: Reference\ntitle: 保留跨库幂等能力\ndescription: Cross-KB shared guard kept by secondary chain.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: repo://shared/src/keep-guard.ts\n---\n\n# 保留跨库幂等能力\n\n## 契约\n\nKEEP-GUARD-TOKEN: 跨库幂等能力必须被副链完整保留。\n`,
        );
        await seed(
          owner,
          kbShared,
          dropGuardPath,
          `---\ntype: Reference\ntitle: 待移除跨库能力\ndescription: Cross-KB shared guard explicitly removed later.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: repo://shared/src/drop-guard.ts\n---\n\n# 待移除跨库能力\n\n## 契约\n\nDROP-GUARD-TOKEN: 显式移除后应清理关联声明。\n`,
        );
        for (const p of [keepGuardPath, dropGuardPath]) {
          await owner.post(kb(kbShared, "/pages/verify"), { page: p });
        }

        const syncDoc = "docs/sync-entry.md";
        const asyncDoc = "docs/async-worker.md";
        const fallbackDoc = "docs/fallback-guide.md";
        const localSharedDoc = "docs/local-shared-cap.md";
        const removableDoc = "docs/removable-step.md";

        await seed(
          owner,
          kbMain,
          syncDoc,
          `---\ntype: Reference\ntitle: 同步入口页\nstatus: stable\nsources:\n  - resource: repo://src/sync-entry.ts\n---\n\n# 同步入口页\n\n## 入口\n\nSYNC-ENTRY-MARKER: syncEntry 处理主链路请求。\n`,
        );
        await seed(
          owner,
          kbMain,
          asyncDoc,
          `---\ntype: Reference\ntitle: 异步处理页\nstatus: stable\nsources:\n  - resource: repo://src/async-worker.ts\n  - resource: repo://src/shared-helper.ts\n---\n\n# 异步处理页\n\n## 异步\n\nASYNC-WORKER-MARKER: asyncWorker 消费异步事件并调用 shared-helper。\n`,
        );
        await seed(
          owner,
          kbMain,
          fallbackDoc,
          `---\ntype: Guide\ntitle: 顶层兜底说明\nstatus: stable\nsources:\n  - resource: repo://src/fallback-guide.ts\n---\n\n# 顶层兜底说明\n\n## 兜底\n\nFALLBACK-GUIDE-MARKER: 当链路未声明步骤时回退到顶层 steps。\n`,
        );
        await seed(
          owner,
          kbMain,
          localSharedDoc,
          `---\ntype: Reference\ntitle: 本地共享限流能力\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: repo://src/local-shared.ts\n---\n\n# 本地共享限流能力\n\n## 限流\n\nLOCAL-SHARED-MARKER: localRateLimit 为本地共享能力。\n`,
        );
        await seed(
          owner,
          kbMain,
          removableDoc,
          `---\ntype: Reference\ntitle: 待移除步骤页\nstatus: stable\nsources:\n  - resource: repo://src/only-removable.ts\n  - resource: repo://src/shared-helper.ts\n---\n\n# 待移除步骤页\n\n## 逻辑\n\nREMOVABLE-STEP-MARKER: 该页将在显式移除回归测试中从所有链路移除。\n`,
        );
        for (const p of [
          syncDoc,
          asyncDoc,
          fallbackDoc,
          localSharedDoc,
          removableDoc,
        ]) {
          await owner.post(kb(kbMain, "/pages/verify"), { page: p });
        }

        const domainPath = String(
          asRecord(
            (
              await owner.post(kb(kbMain, "/domains"), {
                title: "裁剪保护测试域",
                owner: "架构治理组",
                body: "## 边界\n\n验证单列、双层与多链场景保存时的依赖裁剪保护。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbMain, "/pages/verify"), {
          page: domainPath,
          publish: true,
        });

        const pageHash = async (kbId: string, pagePath: string) =>
          String(
            asRecord((await owner.getPage(kbId, pagePath)).page).versionHash,
          );

        const [
          vDomain,
          vSync,
          vAsync,
          vFallback,
          vLocalShared,
          vRemovable,
          vKeepGuard,
          vDropGuard,
        ] = await Promise.all([
          pageHash(kbMain, domainPath),
          pageHash(kbMain, syncDoc),
          pageHash(kbMain, asyncDoc),
          pageHash(kbMain, fallbackDoc),
          pageHash(kbMain, localSharedDoc),
          pageHash(kbMain, removableDoc),
          pageHash(kbShared, keepGuardPath),
          pageHash(kbShared, dropGuardPath),
        ]);

        const legacyCreate = asRecord(
          (
            await owner.post(kb(kbMain, "/scenarios"), {
              title: "样本一旧版单列场景",
              domain: domainPath,
              owner: "架构治理组",
              body: "## 规则\n\n仅使用扁平 steps 列表。",
              steps: [
                {
                  action: "核对同步入口",
                  page: syncDoc,
                  symbol: "syncEntry",
                  direction: "calls",
                },
                {
                  action: "核对顶层兜底",
                  page: fallbackDoc,
                  symbol: "fallbackDefault",
                },
              ],
            })
          ).page,
        );
        const legacyPath = String(legacyCreate.path);
        await owner.post(kb(kbMain, "/scenarios"), {
          path: legacyPath,
          expectedVersionHash: String(legacyCreate.versionHash),
          title: "样本一旧版单列场景",
          domain: domainPath,
          owner: "架构治理组",
          body: "## 规则\n\n仅使用扁平 steps 列表（二次保存核对）。",
          steps: [
            {
              action: "核对同步入口",
              page: syncDoc,
              symbol: "syncEntry",
              direction: "calls",
            },
            {
              action: "核对顶层兜底",
              page: fallbackDoc,
              symbol: "fallbackDefault",
            },
          ],
          expectedDependencies: {
            [domainPath]: vDomain,
            [syncDoc]: vSync,
            [fallbackDoc]: vFallback,
          },
        });
        await owner.post(kb(kbMain, "/pages/verify"), {
          page: legacyPath,
          publish: true,
        });
        const legacyCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbMain, "/scenarios")),
        );
        const legacyReport = legacyCatalog.items.find(
          (item) => item.path === legacyPath,
        );
        expect(legacyReport?.state).toBe("ready");
        expect(legacyReport?.chains).toBeUndefined();
        expect(legacyReport?.sharedDependencies).toBeUndefined();
        expect(legacyReport?.claimBindings).toBeUndefined();
        expect(
          legacyReport?.steps.map((st) => ({
            action: st.action,
            page: st.page,
            symbol: st.symbol,
            direction: st.direction,
          })),
        ).toEqual([
          {
            action: "核对同步入口",
            page: syncDoc,
            symbol: "syncEntry",
            direction: "calls",
          },
          {
            action: "核对顶层兜底",
            page: fallbackDoc,
            symbol: "fallbackDefault",
            direction: undefined,
          },
        ]);

        const dualCreate = asRecord(
          (
            await owner.post(kb(kbMain, "/scenarios"), {
              title: "样本二双层差异场景",
              domain: domainPath,
              owner: "架构治理组",
              body: "## 规则\n\n顶层 steps 与 chains[].steps 不同，且保留空步骤链路的回退语义。",
              steps: [
                {
                  action: "顶层兜底步骤",
                  page: fallbackDoc,
                  symbol: "fallbackDefault",
                },
              ],
              chains: [
                {
                  id: "sync-chain",
                  name: "同步主链",
                  entry: "syncEntry",
                  kind: "sync",
                  steps: [
                    {
                      action: "执行同步入口",
                      page: syncDoc,
                      kind: "api",
                      symbol: "syncEntry",
                      chainId: "sync-chain",
                    },
                  ],
                },
                {
                  id: "async-chain",
                  name: "异步副链",
                  entry: "asyncWorker",
                  kind: "async",
                  steps: [
                    {
                      action: "执行异步处理",
                      page: asyncDoc,
                      kind: "event",
                      symbol: "asyncWorker",
                      chainId: "async-chain",
                    },
                  ],
                },
                {
                  id: "fallback-chain",
                  name: "顶层回退链",
                  entry: "fallbackEntry",
                  kind: "fallback",
                  steps: [],
                },
              ],
            })
          ).page,
        );
        const dualPath = String(dualCreate.path);
        await owner.post(kb(kbMain, "/scenarios"), {
          path: dualPath,
          expectedVersionHash: String(dualCreate.versionHash),
          title: "样本二双层差异场景",
          domain: domainPath,
          owner: "架构治理组",
          body: "## 规则\n\n带 expectedDependencies 二次保存后双层与回退语义保持不变。",
          steps: [
            {
              action: "顶层兜底步骤",
              page: fallbackDoc,
              symbol: "fallbackDefault",
            },
          ],
          chains: [
            {
              id: "sync-chain",
              name: "同步主链",
              entry: "syncEntry",
              kind: "sync",
              steps: [
                {
                  action: "执行同步入口",
                  page: syncDoc,
                  kind: "api",
                  symbol: "syncEntry",
                  chainId: "sync-chain",
                },
              ],
            },
            {
              id: "async-chain",
              name: "异步副链",
              entry: "asyncWorker",
              kind: "async",
              steps: [
                {
                  action: "执行异步处理",
                  page: asyncDoc,
                  kind: "event",
                  symbol: "asyncWorker",
                  chainId: "async-chain",
                },
              ],
            },
            {
              id: "fallback-chain",
              name: "顶层回退链",
              entry: "fallbackEntry",
              kind: "fallback",
              steps: [],
            },
          ],
          expectedDependencies: {
            [domainPath]: vDomain,
            [fallbackDoc]: vFallback,
            [syncDoc]: vSync,
            [asyncDoc]: vAsync,
          },
        });
        await owner.post(kb(kbMain, "/pages/verify"), {
          page: dualPath,
          publish: true,
        });
        const dualCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbMain, "/scenarios")),
        );
        const dualReport = dualCatalog.items.find(
          (item) => item.path === dualPath,
        );
        expect(dualReport?.state).toBe("ready");
        expect(dualReport?.steps.map((st) => st.page)).toEqual([fallbackDoc]);
        expect(
          dualReport?.chains?.map((ch) => ({
            id: ch.id,
            pages: ch.steps.map((st) => st.page),
          })),
        ).toEqual([
          { id: "sync-chain", pages: [syncDoc] },
          { id: "async-chain", pages: [asyncDoc] },
          { id: "fallback-chain", pages: [] },
        ]);

        const [packSync, packAsync, packFallback, packAll] = await Promise.all([
          api.post("/api/v1/context/pack", {
            kbId: kbMain,
            scenario: dualPath,
            chain: "sync-chain",
            trust: "current",
          }),
          api.post("/api/v1/context/pack", {
            kbId: kbMain,
            scenario: dualPath,
            chain: "async-chain",
            trust: "current",
          }),
          api.post("/api/v1/context/pack", {
            kbId: kbMain,
            scenario: dualPath,
            chain: "fallback-chain",
            trust: "current",
          }),
          api.post("/api/v1/context/pack", {
            kbId: kbMain,
            scenario: dualPath,
            trust: "current",
          }),
        ]).then((rows) =>
          rows.map((r) => S.ContextPackResponseSchema.parse(r)),
        );
        expect(packSync.matchedPages.map((p) => p.page)).toContain(syncDoc);
        expect(packSync.matchedPages.map((p) => p.page)).not.toContain(
          fallbackDoc,
        );
        expect(packSync.matchedPages.map((p) => p.page)).not.toContain(
          asyncDoc,
        );
        expect(packAsync.matchedPages.map((p) => p.page)).toContain(asyncDoc);
        expect(packAsync.matchedPages.map((p) => p.page)).not.toContain(
          fallbackDoc,
        );
        expect(packFallback.matchedPages.map((p) => p.page)).toContain(
          fallbackDoc,
        );
        expect(packFallback.matchedPages.map((p) => p.page)).not.toContain(
          syncDoc,
        );
        expect(packFallback.matchedPages.map((p) => p.page)).not.toContain(
          asyncDoc,
        );
        expect(packAll.matchedPages.map((p) => p.page)).toEqual(
          expect.arrayContaining([fallbackDoc, syncDoc, asyncDoc]),
        );

        const allClaims: S.ScenarioClaimBinding[] = [
          {
            id: "cb-sync-src",
            statement: "同步入口声明",
            chainId: "default-sync",
            resource: "repo://src/sync-entry.ts#L1-L5",
          },
          {
            id: "cb-async-src",
            statement: "异步副链代码声明",
            chainId: "secondary-async",
            resource: "repo://src/async-worker.ts#L1-L5",
          },
          {
            id: "cb-async-page",
            statement: "异步副链文档声明",
            chainId: "secondary-async",
            resource: asyncDoc,
          },
          {
            id: "cb-shared-helper",
            statement: "副链与待移除页共享源码声明",
            chainId: "secondary-async",
            resource: "repo://src/shared-helper.ts#L1-L8",
          },
          {
            id: "cb-local-shared",
            statement: "本地共享能力页声明",
            chainId: "secondary-async",
            resource: localSharedDoc,
          },
          {
            id: "cb-local-shared-src",
            statement: "本地共享能力源码声明",
            chainId: "secondary-async",
            resource: "repo://src/local-shared.ts#L1-L5",
          },
          {
            id: "cb-cross-keep",
            statement: "保留跨库能力声明",
            chainId: "secondary-async",
            resource: `${kbShared}:${keepGuardPath}`,
          },
          {
            id: "cb-drop-page",
            statement: "待移除本地页声明",
            chainId: "secondary-async",
            resource: removableDoc,
          },
          {
            id: "cb-drop-src",
            statement: "待移除本地页独占源码声明",
            chainId: "secondary-async",
            resource: "repo://src/only-removable.ts#L1-L5",
          },
          {
            id: "cb-drop-cross",
            statement: "待移除跨库能力声明",
            chainId: "secondary-async",
            resource: `${kbShared}:${dropGuardPath}`,
          },
        ];

        const fullExpectedDeps = {
          [domainPath]: vDomain,
          [syncDoc]: vSync,
          [asyncDoc]: vAsync,
          [localSharedDoc]: vLocalShared,
          [removableDoc]: vRemovable,
          [`${kbShared}:${keepGuardPath}`]: vKeepGuard,
          [`${kbShared}:${dropGuardPath}`]: vDropGuard,
        };

        const multiCreate = asRecord(
          (
            await owner.post(kb(kbMain, "/scenarios"), {
              title: "样本三默认链派生多链场景",
              domain: domainPath,
              owner: "架构治理组",
              body: "## 规则\n\n顶层 steps 仅从 default-sync 派生，副链与共享依赖引用其他本地和跨库页面。",
              steps: [
                {
                  action: "默认同步入口",
                  page: syncDoc,
                  kind: "api",
                  symbol: "syncEntry",
                  chainId: "default-sync",
                },
              ],
              chains: [
                {
                  id: "default-sync",
                  name: "默认同步链",
                  entry: "syncEntry",
                  kind: "sync",
                  steps: [
                    {
                      action: "默认同步入口",
                      page: syncDoc,
                      kind: "api",
                      symbol: "syncEntry",
                      chainId: "default-sync",
                    },
                  ],
                },
                {
                  id: "secondary-async",
                  name: "异步扩展副链",
                  entry: "asyncWorker",
                  kind: "async",
                  steps: [
                    {
                      action: "副链本地异步处理",
                      page: asyncDoc,
                      kind: "event",
                      symbol: "asyncWorker",
                      chainId: "secondary-async",
                    },
                    {
                      action: "副链跨库幂等锁",
                      page: keepGuardPath,
                      refKind: "shared_capability",
                      refKbId: kbShared,
                      direction: "calls",
                      chainId: "secondary-async",
                    },
                    {
                      action: "副链待移除步骤",
                      page: removableDoc,
                      kind: "rule",
                      chainId: "secondary-async",
                    },
                  ],
                },
              ],
              sharedDependencies: [
                {
                  id: "dep-cross-keep",
                  kind: "shared_capability",
                  kbId: kbShared,
                  page: keepGuardPath,
                  role: "跨库防重",
                  chainId: "secondary-async",
                },
                {
                  id: "dep-local-keep",
                  kind: "shared_capability",
                  page: localSharedDoc,
                  role: "本地共享限流",
                  chainId: "secondary-async",
                },
                {
                  id: "dep-cross-drop",
                  kind: "shared_capability",
                  kbId: kbShared,
                  page: dropGuardPath,
                  role: "待移除跨库依赖",
                  chainId: "secondary-async",
                },
              ],
              claimBindings: allClaims,
              expectedDependencies: fullExpectedDeps,
            })
          ).page,
        );
        const multiPath = String(multiCreate.path);
        const afterKeepCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbMain, "/scenarios")),
        );
        const afterKeep = afterKeepCatalog.items.find(
          (item) => item.path === multiPath,
        );
        expect(afterKeep?.steps.map((st) => st.page)).toEqual([syncDoc]);
        expect(
          afterKeep?.chains?.map((ch) => ({
            id: ch.id,
            refs: ch.steps.map((st) =>
              st.refKbId ? `${st.refKbId}:${st.page}` : st.page,
            ),
          })),
        ).toEqual([
          { id: "default-sync", refs: [syncDoc] },
          {
            id: "secondary-async",
            refs: [asyncDoc, `${kbShared}:${keepGuardPath}`, removableDoc],
          },
        ]);
        expect(afterKeep?.sharedDependencies?.map((d) => d.id)).toEqual([
          "dep-cross-keep",
          "dep-local-keep",
          "dep-cross-drop",
        ]);
        expect(afterKeep?.claimBindings?.map((cb) => cb.id)).toEqual(
          allClaims.map((cb) => cb.id),
        );

        await owner.post(kb(kbMain, "/scenarios"), {
          path: multiPath,
          expectedVersionHash: String(multiCreate.versionHash),
          title: "样本三默认链派生多链场景",
          domain: domainPath,
          owner: "架构治理组",
          body: "## 规则\n\n从所有链路与共享依赖显式移除 removableDoc 与 dropGuardPath 后，仅清理对应声明。",
          steps: [
            {
              action: "默认同步入口",
              page: syncDoc,
              kind: "api",
              symbol: "syncEntry",
              chainId: "default-sync",
            },
          ],
          chains: [
            {
              id: "default-sync",
              name: "默认同步链",
              entry: "syncEntry",
              kind: "sync",
              steps: [
                {
                  action: "默认同步入口",
                  page: syncDoc,
                  kind: "api",
                  symbol: "syncEntry",
                  chainId: "default-sync",
                },
              ],
            },
            {
              id: "secondary-async",
              name: "异步扩展副链",
              entry: "asyncWorker",
              kind: "async",
              steps: [
                {
                  action: "副链本地异步处理",
                  page: asyncDoc,
                  kind: "event",
                  symbol: "asyncWorker",
                  chainId: "secondary-async",
                },
                {
                  action: "副链跨库幂等锁",
                  page: keepGuardPath,
                  refKind: "shared_capability",
                  refKbId: kbShared,
                  direction: "calls",
                  chainId: "secondary-async",
                },
              ],
            },
          ],
          sharedDependencies: [
            {
              id: "dep-cross-keep",
              kind: "shared_capability",
              kbId: kbShared,
              page: keepGuardPath,
              role: "跨库防重",
              chainId: "secondary-async",
            },
            {
              id: "dep-local-keep",
              kind: "shared_capability",
              page: localSharedDoc,
              role: "本地共享限流",
              chainId: "secondary-async",
            },
          ],
          claimBindings: allClaims,
          expectedDependencies: fullExpectedDeps,
        });

        const afterPruneCatalog = S.ScenarioListSchema.parse(
          await owner.get(kb(kbMain, "/scenarios")),
        );
        const afterPrune = afterPruneCatalog.items.find(
          (item) => item.path === multiPath,
        );
        expect(afterPrune?.steps.map((st) => st.page)).toEqual([syncDoc]);
        expect(
          afterPrune?.chains?.map((ch) => ({
            id: ch.id,
            refs: ch.steps.map((st) =>
              st.refKbId ? `${st.refKbId}:${st.page}` : st.page,
            ),
          })),
        ).toEqual([
          { id: "default-sync", refs: [syncDoc] },
          {
            id: "secondary-async",
            refs: [asyncDoc, `${kbShared}:${keepGuardPath}`],
          },
        ]);
        expect(afterPrune?.sharedDependencies?.map((d) => d.id)).toEqual([
          "dep-cross-keep",
          "dep-local-keep",
        ]);
        expect(afterPrune?.claimBindings?.map((cb) => cb.id)).toEqual([
          "cb-sync-src",
          "cb-async-src",
          "cb-async-page",
          "cb-shared-helper",
          "cb-local-shared",
          "cb-local-shared-src",
          "cb-cross-keep",
        ]);
        const multiMd = await pageMd(owner, kbMain, multiPath);
        const multiFields = parseFrontmatterFields(multiMd);
        const savedScenario = S.ScenarioDefinitionSchema.parse(
          multiFields?.[S.SCENARIO_KEY],
        );
        expect(savedScenario.chains?.map((ch) => ch.id)).toEqual([
          "default-sync",
          "secondary-async",
        ]);
        expect(savedScenario.claimBindings?.map((cb) => cb.id)).toEqual([
          "cb-sync-src",
          "cb-async-src",
          "cb-async-page",
          "cb-shared-helper",
          "cb-local-shared",
          "cb-local-shared-src",
          "cb-cross-keep",
        ]);
      },
    );

    test("GET /api/v1/kbs/:kbId/requests/:requestId enforces maintainer/requester RBAC and scenario compile preserves empty-steps fallback chains", async () => {
      const kbReq = await mkKb(owner, "Request Lookup & Fallback Compile KB");
      const kbOther = await mkKb(owner, "Request Lookup Isolation KB");

      const inviteViewer = async (email: string, name: string, ip: string) => {
        const inv = await owner.post(
          "/api/v1/workspaces/ws-default/invitations",
          { email, role: "viewer" },
          201,
        );
        const token = String(inv.inviteUrl).replace("/invite/", "");
        const acc = await httpRequest(
          baseUrl,
          `/api/v1/auth/invitations/${token}/accept`,
          {
            method: "POST",
            headers: { "X-Forwarded-For": ip },
            body: { name, password: "ViewerPassword123!" },
          },
        );
        expect(acc.status).toBe(200);
        return createClient(baseUrl, {
          cookie: extractSessionCookie(acc.headers),
          origin: baseUrl,
        });
      };

      const viewerA = await inviteViewer(
        "viewer-a@okf-livex.test",
        "Viewer A",
        "10.0.12.2",
      );
      const viewerB = await inviteViewer(
        "viewer-b@okf-livex.test",
        "Viewer B",
        "10.0.12.3",
      );

      const viewerReq = S.KnowledgeRequestSchema.parse(
        (
          await viewerA.post(
            kb(kbReq, "/requests"),
            { question: "Viewer A 专属工单：渠道超时兜底策略是什么？" },
            201,
          )
        ).request,
      );
      const ownerReq = S.KnowledgeRequestSchema.parse(
        (
          await owner.post(
            kb(kbReq, "/requests"),
            { question: "Owner 内部工单：灰度放量窗口如何配置？" },
            201,
          )
        ).request,
      );

      const byOwner = S.KnowledgeRequestSchema.parse(
        (await owner.get(kb(kbReq, `/requests/${viewerReq.id}`))).request,
      );
      expect(byOwner).toEqual(viewerReq);

      const byOwnerTeam = S.KnowledgeRequestSchema.parse(
        (await owner.get(kb(kbReq, `/requests/${viewerReq.id}?scope=team`)))
          .request,
      );
      expect(byOwnerTeam).toEqual(viewerReq);
      await owner.get(kb(kbReq, `/requests/${viewerReq.id}?scope=mine`), 404);
      const ownerOwnMine = S.KnowledgeRequestSchema.parse(
        (await owner.get(kb(kbReq, `/requests/${ownerReq.id}?scope=mine`)))
          .request,
      );
      expect(ownerOwnMine).toEqual(ownerReq);

      const byApi = S.KnowledgeRequestSchema.parse(
        (await api.get(kb(kbReq, `/requests/${viewerReq.id}`))).request,
      );
      expect(byApi).toEqual(viewerReq);

      const byRequester = S.KnowledgeRequestSchema.parse(
        (await viewerA.get(kb(kbReq, `/requests/${viewerReq.id}`))).request,
      );
      expect(byRequester).toEqual(viewerReq);
      const byRequesterMine = S.KnowledgeRequestSchema.parse(
        (await viewerA.get(kb(kbReq, `/requests/${viewerReq.id}?scope=mine`)))
          .request,
      );
      expect(byRequesterMine).toEqual(viewerReq);

      await viewerB.get(kb(kbReq, `/requests/${viewerReq.id}`), 404);
      await viewerB.get(kb(kbReq, `/requests/${viewerReq.id}?scope=team`), 404);
      await viewerA.get(kb(kbReq, `/requests/${ownerReq.id}`), 404);
      await viewerA.get(kb(kbReq, `/requests/${ownerReq.id}?scope=team`), 404);
      await owner.get(kb(kbReq, "/requests/req_nonexistent_id"), 404);
      await owner.get(kb(kbOther, `/requests/${viewerReq.id}`), 404);

      const replied = S.KnowledgeRequestSchema.parse(
        (
          await owner.post(kb(kbReq, `/requests/${viewerReq.id}/reply`), {
            answer: "超时 15 分钟后由主动查单兜底任务接管。",
          })
        ).request,
      );
      const afterReply = S.KnowledgeRequestSchema.parse(
        (await viewerA.get(kb(kbReq, `/requests/${viewerReq.id}`))).request,
      );
      expect(afterReply).toEqual(replied);
      expect(afterReply.answer).toBe("超时 15 分钟后由主动查单兜底任务接管。");

      const fallbackDoc = "docs/fallback-compile.md";
      const syncDoc = "docs/sync-compile.md";
      const asyncDoc = "docs/async-compile.md";
      await seed(
        owner,
        kbReq,
        fallbackDoc,
        mdDoc(
          "Guide",
          "兜底处理规范",
          "Fallback specification.",
          "## 兜底流程\n\nfallbackDefault 负责未命中专用链路时的默认兜底。",
        ),
      );
      await seed(
        owner,
        kbReq,
        syncDoc,
        mdDoc(
          "Reference",
          "同步主链入口",
          "Sync entry reference.",
          "## 同步入口\n\nsyncEntry 处理实时同步请求。",
        ),
      );
      await seed(
        owner,
        kbReq,
        asyncDoc,
        mdDoc(
          "Reference",
          "异步回调消费",
          "Async consumer reference.",
          "## 异步消费\n\nasyncWorker 消费回调重试事件。",
        ),
      );
      for (const p of [fallbackDoc, syncDoc, asyncDoc]) {
        await owner.post(kb(kbReq, "/pages/verify"), { page: p });
      }
      const domainPath = String(
        asRecord(
          (
            await owner.post(kb(kbReq, "/domains"), {
              title: "编纂回退域",
              owner: "架构治理组",
              body: "## 边界\n\n验证多链场景编纂时保留空步骤回退链。",
            })
          ).page,
        ).path,
      );
      await owner.post(kb(kbReq, "/pages/verify"), {
        page: domainPath,
        publish: true,
      });

      const created = asRecord(
        (
          await owner.post(kb(kbReq, "/scenarios"), {
            title: "含空步骤回退链的编纂场景",
            domain: domainPath,
            owner: "架构治理组",
            body: "## 规则\n\n同步主链、异步副链与空步骤回退链并存。",
            steps: [
              {
                action: "核对顶层兜底规范",
                page: fallbackDoc,
                symbol: "fallbackDefault",
              },
            ],
            chains: [
              {
                id: "sync-chain",
                name: "同步主链",
                entry: "syncEntry",
                kind: "sync",
                steps: [
                  {
                    action: "执行同步入口",
                    page: syncDoc,
                    kind: "api",
                    symbol: "syncEntry",
                    chainId: "sync-chain",
                  },
                ],
              },
              {
                id: "async-chain",
                name: "异步副链",
                entry: "asyncWorker",
                kind: "async",
                steps: [
                  {
                    action: "执行异步消费",
                    page: asyncDoc,
                    kind: "event",
                    symbol: "asyncWorker",
                    chainId: "async-chain",
                  },
                ],
              },
              {
                id: "fallback-chain",
                name: "顶层回退链",
                entry: "fallbackEntry",
                kind: "fallback",
                condition: "无匹配子链时回退顶层步骤",
                steps: [],
              },
            ],
          })
        ).page,
      );
      const scenePath = String(created.path);

      const compiled = S.ScenarioCompilationSchema.parse(
        await owner.post(kb(kbReq, "/scenarios/compile"), {
          scenario: scenePath,
          mode: "fallback",
        }),
      );
      expect(compiled.draft).toBeDefined();
      const draftChains = compiled.draft?.chains ?? [];
      expect(draftChains.map((c) => c.id)).toEqual([
        "sync-chain",
        "async-chain",
        "fallback-chain",
      ]);
      const preservedFallback = draftChains.find(
        (c) => c.id === "fallback-chain",
      );
      expect(preservedFallback).toEqual({
        id: "fallback-chain",
        name: "顶层回退链",
        entry: "fallbackEntry",
        kind: "fallback",
        condition: "无匹配子链时回退顶层步骤",
        steps: [],
      });

      await owner.post(kb(kbReq, "/scenarios"), compiled.draft);
      const afterAdopt = S.ScenarioListSchema.parse(
        await owner.get(kb(kbReq, "/scenarios")),
      ).items.find((item) => item.path === scenePath);
      expect(afterAdopt?.chains?.map((c) => c.id)).toEqual([
        "sync-chain",
        "async-chain",
        "fallback-chain",
      ]);
      expect(
        afterAdopt?.chains?.find((c) => c.id === "fallback-chain")?.steps,
      ).toEqual([]);

      const createdFirstFallback = asRecord(
        (
          await owner.post(kb(kbReq, "/scenarios"), {
            title: "首位空步骤回退链编纂场景",
            domain: domainPath,
            owner: "架构治理组",
            body: "## 规则\n\n空步骤回退链位于首位时编纂与采纳均不得回填步骤。",
            steps: [
              {
                action: "核对顶层兜底规范",
                page: fallbackDoc,
                symbol: "fallbackDefault",
              },
            ],
            chains: [
              {
                id: "fallback-chain",
                name: "首位顶层回退链",
                entry: "fallbackEntry",
                kind: "fallback",
                condition: "无匹配子链时回退顶层步骤",
                steps: [],
              },
              {
                id: "sync-chain",
                name: "同步主链",
                entry: "syncEntry",
                kind: "sync",
                steps: [
                  {
                    action: "执行同步入口",
                    page: syncDoc,
                    kind: "api",
                    symbol: "syncEntry",
                    chainId: "sync-chain",
                  },
                ],
              },
              {
                id: "async-chain",
                name: "异步副链",
                entry: "asyncWorker",
                kind: "async",
                steps: [
                  {
                    action: "执行异步消费",
                    page: asyncDoc,
                    kind: "event",
                    symbol: "asyncWorker",
                    chainId: "async-chain",
                  },
                ],
              },
            ],
          })
        ).page,
      );
      const firstFallbackPath = String(createdFirstFallback.path);

      const compiledFirstFallback = S.ScenarioCompilationSchema.parse(
        await owner.post(kb(kbReq, "/scenarios/compile"), {
          scenario: firstFallbackPath,
          mode: "fallback",
        }),
      );
      expect(compiledFirstFallback.draft).toBeDefined();
      const firstDraftChains = compiledFirstFallback.draft?.chains ?? [];
      expect(firstDraftChains.map((c) => c.id)).toEqual([
        "fallback-chain",
        "sync-chain",
        "async-chain",
      ]);
      expect(firstDraftChains[0]).toEqual({
        id: "fallback-chain",
        name: "首位顶层回退链",
        entry: "fallbackEntry",
        kind: "fallback",
        condition: "无匹配子链时回退顶层步骤",
        steps: [],
      });
      expect(
        firstDraftChains
          .find((c) => c.id === "sync-chain")
          ?.steps.map((s) => s.page),
      ).toEqual([syncDoc, fallbackDoc]);

      await owner.post(kb(kbReq, "/scenarios"), compiledFirstFallback.draft);
      const afterAdoptFirst = S.ScenarioListSchema.parse(
        await owner.get(kb(kbReq, "/scenarios")),
      ).items.find((item) => item.path === firstFallbackPath);
      expect(afterAdoptFirst?.chains?.map((c) => c.id)).toEqual([
        "fallback-chain",
        "sync-chain",
        "async-chain",
      ]);
      expect(afterAdoptFirst?.chains?.[0]?.steps).toEqual([]);

      const createdOnlyFallback = asRecord(
        (
          await owner.post(kb(kbReq, "/scenarios"), {
            title: "仅空步骤回退链编纂场景",
            domain: domainPath,
            owner: "架构治理组",
            body: "## 规则\n\n仅有空步骤回退链时应独立生成主链路而不污染原回退链。",
            steps: [
              {
                action: "核对顶层兜底规范",
                page: fallbackDoc,
                symbol: "fallbackDefault",
              },
            ],
            chains: [
              {
                id: "fallback-only",
                name: "唯一顶层回退链",
                entry: "fallbackOnlyEntry",
                kind: "fallback",
                condition: "全部回退顶层步骤",
                steps: [],
              },
            ],
          })
        ).page,
      );
      const onlyFallbackPath = String(createdOnlyFallback.path);

      const compiledOnlyFallback = S.ScenarioCompilationSchema.parse(
        await owner.post(kb(kbReq, "/scenarios/compile"), {
          scenario: onlyFallbackPath,
          mode: "fallback",
        }),
      );
      expect(compiledOnlyFallback.draft).toBeDefined();
      const onlyDraftChains = compiledOnlyFallback.draft?.chains ?? [];
      expect(onlyDraftChains[0]).toEqual({
        id: "fallback-only",
        name: "唯一顶层回退链",
        entry: "fallbackOnlyEntry",
        kind: "fallback",
        condition: "全部回退顶层步骤",
        steps: [],
      });
      expect(
        onlyDraftChains.some(
          (c) => c.id !== "fallback-only" && c.steps.length > 0,
        ),
      ).toBe(true);

      await owner.post(kb(kbReq, "/scenarios"), compiledOnlyFallback.draft);
      const afterAdoptOnly = S.ScenarioListSchema.parse(
        await owner.get(kb(kbReq, "/scenarios")),
      ).items.find((item) => item.path === onlyFallbackPath);
      expect(afterAdoptOnly?.chains?.[0]?.id).toBe("fallback-only");
      expect(afterAdoptOnly?.chains?.[0]?.steps).toEqual([]);

      const createdCaseDiff = asRecord(
        (
          await owner.post(kb(kbReq, "/scenarios"), {
            title: "大小写区分链ID回退编纂场景",
            domain: domainPath,
            owner: "架构治理组",
            body: "## 规则\n\n小写空回退链 main 与大写主链 Main 必须按精确大小写分别保留。",
            steps: [
              {
                action: "核对顶层兜底规范",
                page: fallbackDoc,
                symbol: "fallbackDefault",
              },
            ],
            chains: [
              {
                id: "main",
                name: "小写空回退链",
                entry: "mainFallbackEntry",
                kind: "fallback",
                condition: "未命中大写主链时回退顶层步骤",
                steps: [],
                branches: [
                  {
                    condition: "命中实时同步主链",
                    targetChainId: "Main",
                    rationale: "跳转到大小写区分的主链",
                  },
                ],
              },
              {
                id: "Main",
                name: "大写同步主链",
                entry: "syncEntry",
                kind: "sync",
                steps: [
                  {
                    action: "执行同步入口",
                    page: syncDoc,
                    kind: "api",
                    symbol: "syncEntry",
                    chainId: "Main",
                  },
                ],
              },
            ],
          })
        ).page,
      );
      const caseDiffPath = String(createdCaseDiff.path);

      const compiledCaseDiff = S.ScenarioCompilationSchema.parse(
        await owner.post(kb(kbReq, "/scenarios/compile"), {
          scenario: caseDiffPath,
          mode: "fallback",
        }),
      );
      expect(compiledCaseDiff.draft).toBeDefined();
      const caseDraftChains = compiledCaseDiff.draft?.chains ?? [];
      expect(caseDraftChains.map((c) => c.id)).toEqual(["main", "Main"]);
      expect(caseDraftChains.find((c) => c.id === "main")).toEqual({
        id: "main",
        name: "小写空回退链",
        entry: "mainFallbackEntry",
        kind: "fallback",
        condition: "未命中大写主链时回退顶层步骤",
        steps: [],
        branches: [
          {
            condition: "命中实时同步主链",
            targetChainId: "Main",
            rationale: "跳转到大小写区分的主链",
          },
        ],
      });
      const compiledMainUpper = caseDraftChains.find((c) => c.id === "Main");
      expect(compiledMainUpper?.steps.map((s) => s.page)).toEqual([
        syncDoc,
        fallbackDoc,
      ]);
      expect(compiledMainUpper?.steps.every((s) => s.chainId === "Main")).toBe(
        true,
      );

      await owner.post(kb(kbReq, "/scenarios"), compiledCaseDiff.draft);
      const afterAdoptCaseDiff = S.ScenarioListSchema.parse(
        await owner.get(kb(kbReq, "/scenarios")),
      ).items.find((item) => item.path === caseDiffPath);
      expect(afterAdoptCaseDiff?.chains?.map((c) => c.id)).toEqual([
        "main",
        "Main",
      ]);
      expect(
        afterAdoptCaseDiff?.chains?.find((c) => c.id === "main")?.steps,
      ).toEqual([]);
      expect(
        afterAdoptCaseDiff?.chains?.find((c) => c.id === "main")?.branches?.[0]
          ?.targetChainId,
      ).toBe("Main");
      expect(
        afterAdoptCaseDiff?.chains
          ?.find((c) => c.id === "Main")
          ?.steps.map((s) => s.page),
      ).toEqual([syncDoc, fallbackDoc]);
    });
  },
);
