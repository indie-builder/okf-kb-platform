import { afterAll, beforeAll, describe, expect, test } from "e2e";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as S from "../../../packages/shared/dist/index.js";
import type { ServerRuntime } from "../../../apps/server/src/app.js";
import {
  GitOkfStorage,
  parseFrontmatterFields,
  setOkfSources,
} from "../../../packages/okf-core/dist/index.js";
import {
  type ApiClient,
  asRecord,
  cleanEnv,
  createClient,
  mdDoc,
  type Rec,
  recs,
  runCliAsync,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-livex-graph-audit-secret-0123456789abcdef";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const mkKb = (c: ApiClient, name: string, mode = "hybrid", language = "zh") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { commitMessage: `Seed ${p}` });
const pageMd = async (c: ApiClient, id: string, p: string) =>
  String(asRecord((await c.getPage(id, p)).page).markdown);
const runGit = (cwd: string, args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).toBe(0);
  return new TextDecoder().decode(r.stdout).trim();
};

describe(
  "LiveX Gate 3: Typed Business Graph, Reverse Impact, Proactive Full Self-Audit & Candidate-Branch Rebase E2E",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let runtime!: ServerRuntime;
    let baseUrl = "";
    let owner!: ApiClient;
    let api!: ApiClient;
    let apiKey = "";
    let prevAllowLocalGit: string | undefined;

    beforeAll(async () => {
      prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
      process.env.ALLOW_LOCAL_GIT_PATHS = "true";
      const b = await harness.boot("okfkb-livex-gate3-", {
        API_KEY_SECRET: PROD_SECRET,
      });
      runtime = b.runtime;
      baseUrl = b.baseUrl;
      owner = (
        await b.setupOwner(
          "livex-g3@okf-livex.test",
          "LiveX Gate3 Owner",
          "LivexGate3Pass123!",
          "LiveX Graph Audit Workspace",
          "10.0.13.1",
        )
      ).client;
      const key = await owner.createKey({
        name: "LiveX Gate3 Admin Key",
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

    test(
      "cross-KB typed business graph + reverse impact + proactive full self-audit + candidate-branch 409 rebase & merge",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Payments Refund Core KB");
        const kbB = await mkKb(owner, "Platform Shared & Notify KB");

        const sharedCapPath = "shared/idempotency-guard.md";
        const notifyDocPath = "docs/notify-consumer.md";
        await seed(
          owner,
          kbB,
          sharedCapPath,
          `---\ntype: Reference\ntitle: 幂等锁共享能力\ndescription: Cross-KB distributed idempotency lock service.\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: repo://platform-sdk/src/idempotency.ts\n---\n\n# 幂等锁共享能力\n\n## 能力契约\n\n提供基于业务唯一键的分布式幂等锁。\n`,
        );
        await seed(
          owner,
          kbB,
          notifyDocPath,
          `---\ntype: Reference\ntitle: 商户通知消费端\nstatus: stable\nsources:\n  - resource: repo://notify-service/src/refund-notify-consumer.ts\n---\n\n# 商户通知消费端\n\n## 消费逻辑\n\n订阅 refund.completed 主题并向商户推送退款终态 webhook。\n`,
        );
        for (const p of [sharedCapPath, notifyDocPath]) {
          await owner.post(kb(kbB, "/pages/verify"), { page: p });
        }
        const domainBPath = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/domains"), {
                title: "平台消息通知",
                owner: "平台基础组",
                body: "## 业务边界\n\n负责事件消费与商户异步通知投递。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: domainBPath,
          publish: true,
        });
        const notifyScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "退款结果商户通知",
                domain: domainBPath,
                owner: "平台基础组",
                body: "## 规则\n\n消费 refund.completed 并通过幂等锁保证商户只收到一次终态通知。",
                steps: [
                  {
                    action: "消费退款完成事件",
                    page: notifyDocPath,
                    kind: "event",
                    symbol: "refund.completed",
                    direction: "consumes",
                    chainId: "notify-async",
                  },
                  {
                    action: "调用幂等锁防重",
                    page: sharedCapPath,
                    refKind: "shared_capability",
                    direction: "calls",
                    chainId: "notify-async",
                  },
                ],
                chains: [
                  {
                    id: "notify-async",
                    name: "商户异步通知链",
                    entry: "refund.completed",
                    kind: "async",
                    steps: [
                      {
                        action: "消费退款完成事件",
                        page: notifyDocPath,
                        kind: "event",
                        symbol: "refund.completed",
                        direction: "consumes",
                        chainId: "notify-async",
                      },
                      {
                        action: "调用幂等锁防重",
                        page: sharedCapPath,
                        refKind: "shared_capability",
                        direction: "calls",
                        chainId: "notify-async",
                      },
                    ],
                  },
                ],
                sharedDependencies: [
                  {
                    id: "notify-idem",
                    kind: "shared_capability",
                    page: sharedCapPath,
                    role: "商户通知防重",
                    chainId: "notify-async",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: notifyScenePath,
          publish: true,
        });

        const refundRepoDir = harness.initGitRepo(
          "okfkb-livex-g3-refund-",
          {
            "src/callback-handler.ts": [
              "export function handleRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              "    applyIdempotencyGuard(refundNo);",
              '    bus.publish("refund.completed", refundNo);',
              "    return true;",
              "  }",
              "  return false;",
              "}",
              "",
            ].join("\n"),
            "src/retry-worker.ts": [
              "export function onRefundRetry(evt: string) {",
              "  return retryRefundDispatch(evt);",
              "}",
              "export function retryRefundDispatch(evt: string) {",
              "  return evt;",
              "}",
              'bus.subscribe("refund.completed", onRefundRetry);',
              "",
            ].join("\n"),
            "config/gray-release.json": JSON.stringify(
              {
                environments: ["prod-east"],
                gray_refund_v2: {
                  enabled: true,
                  environments: ["prod-east"],
                  percent: 20,
                },
              },
              null,
              2,
            ),
          },
          "Initial refund-service commit",
        );
        const initialSha = runGit(refundRepoDir, ["rev-parse", "HEAD"]);
        const refundSrc = asRecord(
          (
            await owner.post(
              kb(kbA, "/sources"),
              { type: "git", name: "refund-service", uri: refundRepoDir },
              201,
            )
          ).source,
        );
        const refundRepoUri = String(refundSrc.uri ?? refundRepoDir);

        const callbackDoc = "docs/callback-handler.md";
        const retryDoc = "docs/retry-worker.md";
        await seed(
          owner,
          kbA,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调处理器\nstatus: stable\nsources:\n  - resource: ${refundRepoUri}@${initialSha}/src/callback-handler.ts\n---\n\n# 退款回调处理器\n\n## 主逻辑\n\nhandleRefundCallback 发布 refund.completed 事件。\n`,
        );
        await seed(
          owner,
          kbA,
          retryDoc,
          `---\ntype: Reference\ntitle: 退款重试消费者\nstatus: stable\nsources:\n  - resource: ${refundRepoUri}@${initialSha}/src/retry-worker.ts\n---\n\n# 退款重试消费者\n\n## 消费逻辑\n\nonRefundRetry 订阅 refund.completed 主题并执行重试。\n`,
        );
        for (const p of [callbackDoc, retryDoc]) {
          await owner.post(kb(kbA, "/pages/verify"), { page: p });
        }

        const domainAPath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "支付退款",
                owner: "支付交易组",
                body: "## 业务边界\n\n负责渠道退款回调受理与状态推进。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainAPath,
          publish: true,
        });

        const refundScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "退款回调处理",
                domain: domainAPath,
                owner: "支付交易组",
                body: "## 规则\n\n受 gray_refund_v2 灰度控制，调用跨库幂等锁并触发下游商户通知场景。",
                steps: [
                  {
                    action: "受理退款回调并发布事件",
                    page: callbackDoc,
                    kind: "event",
                    symbol: "refund.completed",
                    direction: "publishes",
                    chainId: "callback-sync",
                  },
                  {
                    action: "消费退款事件执行重试",
                    page: retryDoc,
                    kind: "event",
                    symbol: "refund.completed",
                    direction: "consumes",
                    chainId: "retry-async",
                  },
                  {
                    action: "使用跨库幂等锁共享能力",
                    page: sharedCapPath,
                    refKind: "shared_capability",
                    refKbId: kbB,
                    direction: "calls",
                    chainId: "callback-sync",
                  },
                  {
                    action: "触发下游商户通知场景",
                    page: notifyScenePath,
                    refKind: "scenario",
                    refKbId: kbB,
                    direction: "calls",
                    chainId: "retry-async",
                  },
                ],
                chains: [
                  {
                    id: "callback-sync",
                    name: "同步回调链",
                    entry: "handleRefundCallback",
                    kind: "sync",
                    controlIds: ["ctrl-gray-v2"],
                    steps: [
                      {
                        action: "受理退款回调并发布事件",
                        page: callbackDoc,
                        kind: "event",
                        symbol: "refund.completed",
                        direction: "publishes",
                        chainId: "callback-sync",
                      },
                      {
                        action: "使用跨库幂等锁共享能力",
                        page: sharedCapPath,
                        refKind: "shared_capability",
                        refKbId: kbB,
                        direction: "calls",
                        chainId: "callback-sync",
                      },
                    ],
                  },
                  {
                    id: "retry-async",
                    name: "异步重试与通知链",
                    entry: "refund.completed",
                    kind: "async",
                    steps: [
                      {
                        action: "消费退款事件执行重试",
                        page: retryDoc,
                        kind: "event",
                        symbol: "refund.completed",
                        direction: "consumes",
                        chainId: "retry-async",
                      },
                      {
                        action: "触发下游商户通知场景",
                        page: notifyScenePath,
                        refKind: "scenario",
                        refKbId: kbB,
                        direction: "calls",
                        chainId: "retry-async",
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
                    condition: "prod-east 20% 灰度放量",
                    resource: `${refundRepoUri}@${initialSha}/config/gray-release.json`,
                    defaultValue: "true",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-shared-idem",
                    kind: "shared_capability",
                    kbId: kbB,
                    page: sharedCapPath,
                    role: "跨库幂等去重",
                    chainId: "callback-sync",
                  },
                  {
                    id: "dep-notify-scene",
                    kind: "scenario",
                    kbId: kbB,
                    page: notifyScenePath,
                    role: "下游商户通知",
                    chainId: "retry-async",
                  },
                ],
                repoBaselines: [
                  {
                    repository: refundRepoUri,
                    sourceId: String(refundSrc.id),
                    commitSha: initialSha,
                    environment: "prod-east",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: refundScenePath,
          publish: true,
        });

        const graphHttp = S.BusinessGraphResponseSchema.parse(
          await api.get(kb(kbA, "/business-graph?includeWorkspace=true")),
        );
        const graphMcp = S.BusinessGraphResponseSchema.parse(
          await api.mcpTool(
            "kb_business_graph",
            { kbId: kbA, includeWorkspace: true },
            "?profile=read",
          ),
        );
        for (const g of [graphHttp, graphMcp]) {
          expect(g.scope.mode).toBe("workspace");
          expect(g.scope.kbIds).toContain(kbA);
          expect(g.scope.kbIds).toContain(kbB);
          const edgeTypes = new Set(g.edges.map((e) => e.type));
          for (const expectedType of S.BUSINESS_EDGE_TYPES) {
            expect(edgeTypes.has(expectedType)).toBe(true);
          }
        }

        const sharedImpactHttp = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbA, "/impact-analysis"), {
            target: sharedCapPath,
            targetKind: "shared_capability",
            direction: "reverse",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        const sharedImpactMcp = S.ImpactAnalysisResponseSchema.parse(
          await api.mcpTool(
            "kb_impact_analysis",
            {
              kbId: kbA,
              target: sharedCapPath,
              targetKind: "shared_capability",
              direction: "reverse",
              includeWorkspace: true,
              maxDepth: 4,
            },
            "?profile=agent",
          ),
        );
        for (const imp of [sharedImpactHttp, sharedImpactMcp]) {
          expect(imp.resolvedNodeIds.length).toBeGreaterThan(0);
          expect(
            imp.impactedScenarios.some(
              (s) => s.kbId === kbA && s.path === refundScenePath,
            ),
          ).toBe(true);
          expect(
            imp.impactedScenarios.some(
              (s) => s.kbId === kbB && s.path === notifyScenePath,
            ),
          ).toBe(true);
          expect(imp.impactedDomains.some((d) => d.kbId === kbA)).toBe(true);
          expect(imp.impactedDomains.some((d) => d.kbId === kbB)).toBe(true);
          expect(imp.traversalPaths.length).toBeGreaterThan(0);
        }

        const topicImpactHttp = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbA, "/impact-analysis"), {
            target: "refund.completed",
            targetKind: "event",
            direction: "both",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        const topicImpactMcp = S.ImpactAnalysisResponseSchema.parse(
          await api.mcpTool(
            "kb_impact_analysis",
            {
              kbId: kbA,
              target: "refund.completed",
              targetKind: "event",
              direction: "both",
              includeWorkspace: true,
              maxDepth: 4,
            },
            "?profile=read",
          ),
        );
        for (const imp of [topicImpactHttp, topicImpactMcp]) {
          expect(imp.resolvedNodeIds.length).toBeGreaterThan(0);
          expect(imp.impactedConsumers.length).toBeGreaterThan(0);
          expect(
            imp.impactedScenarios.some(
              (s) => s.kbId === kbA && s.path === refundScenePath,
            ),
          ).toBe(true);
          expect(
            imp.impactedScenarios.some(
              (s) => s.kbId === kbB && s.path === notifyScenePath,
            ),
          ).toBe(true);
          expect(imp.impactedDomains.length).toBeGreaterThanOrEqual(2);
          expect(imp.impactedRepos.length).toBeGreaterThan(0);
        }

        const cleanAudit = S.ScenarioAuditRunSchema.parse(
          await api.post(kb(kbA, "/scenarios/audit"), {
            mode: "full_self_audit",
            autoPropose: false,
            escalateGaps: false,
          }),
        );
        expect(
          cleanAudit.findings.filter(
            (f) =>
              f.kind === "unregistered_consumer" ||
              f.kind === "config_control_changed",
          ),
        ).toHaveLength(0);

        writeFileSync(
          path.join(refundRepoDir, "src/shadow-ledger-consumer.ts"),
          [
            "export function onShadowLedgerRefund(evt: string) {",
            "  return evt;",
            "}",
            'bus.subscribe("refund.completed", onShadowLedgerRefund);',
            "",
          ].join("\n"),
        );
        writeFileSync(
          path.join(refundRepoDir, "config/gray-release.json"),
          JSON.stringify(
            {
              environments: ["prod-east"],
              gray_refund_v2: {
                enabled: false,
                environments: ["prod-east"],
                percent: 100,
              },
            },
            null,
            2,
          ),
        );
        runGit(refundRepoDir, ["add", "."]);
        runGit(refundRepoDir, [
          "commit",
          "-m",
          "Add unregistered shadow consumer and mutate gray release config",
        ]);

        const mainBeforeAudit = await pageMd(owner, kbA, refundScenePath);

        const fullAudit = S.ScenarioAuditRunSchema.parse(
          await api.post(kb(kbA, "/scenarios/audit"), {
            mode: "full_self_audit",
            autoPropose: true,
            escalateGaps: true,
          }),
        );
        expect(fullAudit.mode).toBe("full_self_audit");
        expect(
          fullAudit.findings.some(
            (f) =>
              f.kind === "unregistered_consumer" &&
              f.symbol === "onShadowLedgerRefund",
          ),
        ).toBe(true);
        expect(
          fullAudit.findings.some(
            (f) =>
              f.kind === "config_control_changed" &&
              f.controlKey === "gray_refund_v2",
          ),
        ).toBe(true);
        expect(fullAudit.summary.createdProposalIds.length).toBeGreaterThan(0);
        expect(fullAudit.summary.createdRequestIds.length).toBeGreaterThan(0);

        const auditHistory = S.ScenarioAuditHistorySchema.parse(
          await api.get(kb(kbA, "/scenarios/audits")),
        );
        expect(auditHistory.items.some((r) => r.id === fullAudit.id)).toBe(
          true,
        );

        const fetchedAudit = S.ScenarioAuditRunSchema.parse(
          await api.get(kb(kbA, `/scenarios/audits/${fullAudit.id}`)),
        );
        expect(fetchedAudit.id).toBe(fullAudit.id);

        const mcpAudit = S.ScenarioAuditRunSchema.parse(
          await api.mcpTool(
            "kb_scenario_audit",
            {
              kbId: kbA,
              mode: "full_self_audit",
              autoPropose: false,
              escalateGaps: false,
            },
            "?profile=agent",
          ),
        );
        expect(
          mcpAudit.findings.some((f) => f.kind === "unregistered_consumer"),
        ).toBe(true);
        expect(
          mcpAudit.findings.some((f) => f.kind === "config_control_changed"),
        ).toBe(true);

        const kbARequests = recs(
          (await owner.get(kb(kbA, "/requests?scope=team"))).items,
        );
        for (const reqId of fullAudit.summary.createdRequestIds) {
          expect(kbARequests.some((r) => r.id === reqId)).toBe(true);
        }

        const proposalId = fullAudit.summary.createdProposalIds[0]!;
        const propRes = asRecord(
          await owner.get(kb(kbA, `/proposals/${proposalId}`)),
        );
        const proposal = S.KbProposalSchema.parse(propRes.proposal);
        expect(proposal.status).toBe("open");
        expect(proposal.candidateBranch).toBeTruthy();
        expect(proposal.candidateBranch?.startsWith("okf/candidate/")).toBe(
          true,
        );
        expect(proposal.candidateCommitSha).toBeTruthy();
        expect(proposal.candidateBaseSha).toBeTruthy();

        expect(await pageMd(owner, kbA, refundScenePath)).toBe(mainBeforeAudit);

        const storageA = runtime.kbService.storageManager.getKbStorage(kbA);
        expect(storageA instanceof GitOkfStorage).toBe(true);
        const gitStorageA = storageA as GitOkfStorage;
        expect(
          await gitStorageA.listBranches(proposal.candidateBranch!),
        ).toContain(proposal.candidateBranch!);

        await seed(
          owner,
          kbA,
          "docs/unrelated-ops-note.md",
          mdDoc(
            "Guide",
            "无关运维记录",
            "Unrelated main branch update.",
            "## 记录\n\n推进主分支 HEAD 以验证候选分支变基门禁。",
          ),
        );

        const blockedApprove = await owner.req(
          kb(kbA, `/proposals/${proposalId}/approve`),
          { method: "POST", body: { note: "Direct approve should fail" } },
        );
        expect(blockedApprove.status).toBe(409);
        const errObj = asRecord(blockedApprove.json?.error);
        expect(errObj.code).toBe("rebase_required");

        const rebased = S.RebaseProposalResultSchema.parse(
          await api.post(kb(kbA, `/proposals/${proposalId}/rebase`), {}),
        );
        expect(rebased.rebased).toBe(true);
        expect(rebased.conflictFiles).toEqual([]);
        expect(rebased.proposal.rebasedFromSha).toBe(proposal.candidateBaseSha);
        expect(rebased.proposal.reverifiedAt).toBeTruthy();
        expect(rebased.proposal.candidateBaseSha).toBe(rebased.headSha);

        const approved = asRecord(
          await owner.post(kb(kbA, `/proposals/${proposalId}/approve`), {
            note: "Approved after clean rebase",
          }),
        );
        const approvedProp = S.KbProposalSchema.parse(approved.proposal);
        expect(approvedProp.status).toBe("approved");
        expect(approvedProp.appliedCommitSha).toBeTruthy();

        const mainAfterApprove = await pageMd(owner, kbA, refundScenePath);
        expect(mainAfterApprove).not.toBe(mainBeforeAudit);
        expect(mainAfterApprove).toContain("onShadowLedgerRefund");
        expect(
          await gitStorageA.listBranches(proposal.candidateBranch!),
        ).toEqual([]);

        const secondPropMd = `${mainAfterApprove.trimEnd()}\n\n## 补充说明\n\n通过 CLI 变基合并验证。\n`;
        const secondProp = S.KbProposalSchema.parse(
          asRecord(
            await api.post(
              kb(kbA, "/proposals"),
              {
                path: refundScenePath,
                markdown: secondPropMd,
                summary: "CLI rebase test proposal",
              },
              201,
            ),
          ).proposal,
        );
        expect(secondProp.candidateBranch).toBeTruthy();

        await seed(
          owner,
          kbA,
          "docs/unrelated-ops-note-2.md",
          mdDoc(
            "Guide",
            "第二次主分支推进",
            "Second unrelated main commit.",
            "## 记录\n\n验证 okfkb proposal rebase CLI 命令。",
          ),
        );

        const cliDir = harness.tmpDir("okfkb-livex-g3-cli-");
        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: cliDir,
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: apiKey,
        });
        const cliRebase = await runCliAsync(
          ["proposal", "rebase", secondProp.id, "--kb", kbA, "--json"],
          cliDir,
          cliEnv,
        );
        expect(cliRebase.exitCode).toBe(0);
        const cliRebaseJson = JSON.parse(cliRebase.stdout) as Rec;
        expect(cliRebaseJson.rebased).toBe(true);
        const cliRebasedProp = S.KbProposalSchema.parse(cliRebaseJson.proposal);
        expect(cliRebasedProp.rebasedFromSha).toBe(secondProp.candidateBaseSha);
        expect(cliRebasedProp.reverifiedAt).toBeTruthy();

        await seed(
          owner,
          kbA,
          "docs/unrelated-ops-note-3.md",
          mdDoc(
            "Guide",
            "第三次主分支推进",
            "Third unrelated main commit.",
            "## 记录\n\n验证 MCP kb_proposal_rebase 工具。",
          ),
        );
        const mcpRebase = S.RebaseProposalResultSchema.parse(
          await api.mcpTool(
            "kb_proposal_rebase",
            { kbId: kbA, proposalId: secondProp.id },
            "?profile=full",
          ),
        );
        expect(mcpRebase.rebased).toBe(true);
        expect(mcpRebase.proposal.reverifiedAt).toBeTruthy();

        await owner.post(kb(kbA, `/proposals/${secondProp.id}/approve`), {
          note: "Approved after CLI + MCP rebase",
        });
        expect(
          await gitStorageA.listBranches(secondProp.candidateBranch!),
        ).toEqual([]);
      },
    );

    test(
      "plain rule check doc is excluded from impactedConsumers while cross-KB MQ consumes and reverse calls callers remain accurate",
      { timeout: 60_000 },
      async () => {
        const kbRule = await mkKb(owner, "Rule Check Isolation KB");
        const plainRuleDoc = "docs/callback.md";
        const plainRuleSource = "repo://callback-svc/src/callback-rule.ts";
        const auditRuleDoc = "docs/audit-rule.md";
        const auditRuleSource = "repo://audit-svc/src/audit-rule.ts";
        await seed(
          owner,
          kbRule,
          plainRuleDoc,
          `---\ntype: Reference\ntitle: 退款回调规则\ndescription: Plain rule check reference document.\nstatus: stable\nsources:\n  - resource: ${plainRuleSource}\n---\n\n# 退款回调规则\n\n## 核对条款\n\n核对退款回调签名与终态幂等规则。\n`,
        );
        await seed(
          owner,
          kbRule,
          auditRuleDoc,
          `---\ntype: Reference\ntitle: 退款审计规则\ndescription: Plain audit rule check reference document.\nstatus: stable\nsources:\n  - resource: ${auditRuleSource}\n---\n\n# 退款审计规则\n\n## 审计条款\n\n核对退款回调后的异步对账与审计留痕规则。\n`,
        );
        for (const p of [plainRuleDoc, auditRuleDoc]) {
          await owner.post(kb(kbRule, "/pages/verify"), { page: p });
        }

        const ruleDomainPath = String(
          asRecord(
            (
              await owner.post(kb(kbRule, "/domains"), {
                title: "回调规则域",
                owner: "交易规则组",
                body: "## 业务边界\n\n负责回调规则核对。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbRule, "/pages/verify"), {
          page: ruleDomainPath,
          publish: true,
        });

        const ruleScenePath = String(
          asRecord(
            (
              await owner.post(kb(kbRule, "/scenarios"), {
                title: "仅规则核对的回调场景",
                domain: ruleDomainPath,
                owner: "交易规则组",
                body: "## 规则\n\n按规则文档核对退款回调条款。",
                steps: [
                  {
                    action: "核对规则",
                    page: plainRuleDoc,
                    kind: "rule",
                  },
                  {
                    action: "核对审计规则",
                    page: auditRuleDoc,
                    kind: "rule",
                    chainId: "audit-async",
                  },
                ],
                chains: [
                  {
                    id: "callback-sync",
                    name: "同步回调规则核对链",
                    entry: "handleCallbackRule",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对规则",
                        page: plainRuleDoc,
                        kind: "rule",
                      },
                    ],
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbRule, "/pages/verify"), {
          page: ruleScenePath,
          publish: true,
        });

        const ruleGraph = S.BusinessGraphResponseSchema.parse(
          await api.get(kb(kbRule, "/business-graph")),
        );
        expect(
          ruleGraph.edges.some(
            (e) =>
              e.type === "calls" &&
              (e.to.endsWith(`:${plainRuleDoc}`) ||
                e.to.endsWith(`:${auditRuleDoc}`)),
          ),
        ).toBe(false);

        const forwardByPath = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: ruleScenePath,
            targetKind: "scenario",
            direction: "forward",
            maxDepth: 4,
          }),
        );
        const forwardByNodeId = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: `scenario:${kbRule}:${ruleScenePath}`,
            targetKind: "auto",
            direction: "forward",
            maxDepth: 4,
          }),
        );
        const forwardMcp = S.ImpactAnalysisResponseSchema.parse(
          await api.mcpTool(
            "kb_impact_analysis",
            {
              kbId: kbRule,
              target: ruleScenePath,
              targetKind: "scenario",
              direction: "forward",
              maxDepth: 4,
            },
            "?profile=read",
          ),
        );
        for (const imp of [forwardByPath, forwardByNodeId, forwardMcp]) {
          expect(imp.resolvedNodeIds).toContain(
            `scenario:${kbRule}:${ruleScenePath}`,
          );
          expect(imp.impactedConsumers).toEqual([]);
          expect(
            imp.impactedConsumers.some(
              (c) => c.path === plainRuleDoc || c.path === auditRuleDoc,
            ),
          ).toBe(false);
        }

        const reverseFromRuleDoc = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: plainRuleDoc,
            targetKind: "file",
            direction: "reverse",
            maxDepth: 4,
          }),
        );
        const reverseFromRuleSource = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: plainRuleSource,
            targetKind: "file",
            direction: "reverse",
            maxDepth: 4,
          }),
        );
        const reverseFromRuleSourcePath = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: "src/callback-rule.ts",
            targetKind: "file",
            direction: "reverse",
            maxDepth: 4,
          }),
        );
        for (const imp of [
          reverseFromRuleDoc,
          reverseFromRuleSource,
          reverseFromRuleSourcePath,
        ]) {
          const hit = imp.impactedScenarios.find(
            (s) => s.kbId === kbRule && s.path === ruleScenePath,
          );
          expect(hit).toBeTruthy();
          expect(hit?.affectedChains).toEqual(["callback-sync"]);
          expect(imp.impactedDomains.some((d) => d.kbId === kbRule)).toBe(true);
          expect(imp.impactedConsumers).toEqual([]);
        }

        const reverseFromAuditRule = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: auditRuleDoc,
            targetKind: "file",
            direction: "reverse",
            maxDepth: 4,
          }),
        );
        const reverseFromAuditSource = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbRule, "/impact-analysis"), {
            target: auditRuleSource,
            targetKind: "auto",
            direction: "reverse",
            maxDepth: 4,
          }),
        );
        for (const imp of [reverseFromAuditRule, reverseFromAuditSource]) {
          const hit = imp.impactedScenarios.find(
            (s) => s.kbId === kbRule && s.path === ruleScenePath,
          );
          expect(hit).toBeTruthy();
          expect(hit?.affectedChains).toEqual(["audit-async"]);
          expect(imp.impactedDomains.some((d) => d.kbId === kbRule)).toBe(true);
          expect(imp.impactedConsumers).toEqual([]);
        }

        const kbCore = await mkKb(owner, "Cross-Repo Refund Core KB");
        const kbNotify = await mkKb(owner, "Cross-Repo Merchant Notify KB");

        const coreRepoDir = harness.initGitRepo(
          "okfkb-g3-reg-core-",
          {
            "src/refund-callback.ts": [
              "export function handleCoreRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_core_refund_v3")) {',
              "    guardRefundIdempotency(refundNo);",
              '    bus.publish("core.refund.done", refundNo);',
              "    return true;",
              "  }",
              "  return false;",
              "}",
              "",
            ].join("\n"),
            "src/refund-retry.ts": [
              "export function onCoreRefundRetry(evt: string) {",
              "  return executeCoreRefundRetry(evt);",
              "}",
              "export function executeCoreRefundRetry(evt: string) {",
              "  return evt;",
              "}",
              'bus.subscribe("core.refund.done", onCoreRefundRetry);',
              "",
            ].join("\n"),
          },
          "Initial core refund repo",
        );
        const coreSha = runGit(coreRepoDir, ["rev-parse", "HEAD"]);
        const coreSrc = asRecord(
          (
            await owner.post(
              kb(kbCore, "/sources"),
              { type: "git", name: "core-refund-svc", uri: coreRepoDir },
              201,
            )
          ).source,
        );
        const coreRepoUri = String(coreSrc.uri ?? coreRepoDir);

        const notifyRepoDir = harness.initGitRepo(
          "okfkb-g3-reg-notify-",
          {
            "src/merchant-webhook.ts": [
              "export function dispatchMerchantWebhook(refundNo: string) {",
              "  guardRefundIdempotency(refundNo);",
              "  return refundNo;",
              "}",
              "export function onMerchantRefundDone(evt: string) {",
              "  return dispatchMerchantWebhook(evt);",
              "}",
              'bus.subscribe("core.refund.done", onMerchantRefundDone);',
              "",
            ].join("\n"),
          },
          "Initial notify repo",
        );
        const notifySha = runGit(notifyRepoDir, ["rev-parse", "HEAD"]);
        const notifySrc = asRecord(
          (
            await owner.post(
              kb(kbNotify, "/sources"),
              { type: "git", name: "merchant-notify-svc", uri: notifyRepoDir },
              201,
            )
          ).source,
        );
        const notifyRepoUri = String(notifySrc.uri ?? notifyRepoDir);

        const sharedCap = "shared/core-idempotency.md";
        const notifyConsumerDoc = "docs/merchant-notify-consumer.md";
        await seed(
          owner,
          kbNotify,
          sharedCap,
          `---\ntype: Reference\ntitle: 核心幂等共享能力\nstatus: stable\ntags:\n  - ${S.SHARED_CAPABILITY_TAG}\nsources:\n  - resource: ${notifyRepoUri}@${notifySha}/src/merchant-webhook.ts\n---\n\n# 核心幂等共享能力\n\n## 契约\n\n跨库幂等防重服务。\n`,
        );
        await seed(
          owner,
          kbNotify,
          notifyConsumerDoc,
          `---\ntype: Reference\ntitle: 跨库商户通知消费端\nstatus: stable\nsources:\n  - resource: ${notifyRepoUri}@${notifySha}/src/merchant-webhook.ts\n---\n\n# 跨库商户通知消费端\n\n## 消费逻辑\n\nonMerchantRefundDone 订阅 core.refund.done。\n`,
        );
        for (const p of [sharedCap, notifyConsumerDoc]) {
          await owner.post(kb(kbNotify, "/pages/verify"), { page: p });
        }

        const notifyDomainPath = String(
          asRecord(
            (
              await owner.post(kb(kbNotify, "/domains"), {
                title: "跨库商户通知域",
                owner: "通知平台组",
                body: "## 业务边界\n\n消费退款完成事件并投递商户回调。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbNotify, "/pages/verify"), {
          page: notifyDomainPath,
          publish: true,
        });

        const notifyScenarioPath = String(
          asRecord(
            (
              await owner.post(kb(kbNotify, "/scenarios"), {
                title: "跨库商户退款通知",
                domain: notifyDomainPath,
                owner: "通知平台组",
                body: "## 规则\n\n订阅 core.refund.done 并使用核心幂等共享能力。",
                steps: [
                  {
                    action: "消费核心退款完成事件",
                    page: notifyConsumerDoc,
                    kind: "event",
                    symbol: "core.refund.done",
                    direction: "consumes",
                    chainId: "merchant-async",
                  },
                  {
                    action: "使用核心幂等共享能力",
                    page: sharedCap,
                    refKind: "shared_capability",
                    direction: "calls",
                    chainId: "merchant-async",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-merchant-idem",
                    kind: "shared_capability",
                    page: sharedCap,
                    role: "通知防重",
                    chainId: "merchant-async",
                  },
                ],
                repoBaselines: [
                  {
                    repository: notifyRepoUri,
                    sourceId: String(notifySrc.id),
                    commitSha: notifySha,
                    environment: "prod",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbNotify, "/pages/verify"), {
          page: notifyScenarioPath,
          publish: true,
        });

        const coreRuleDoc = "docs/callback.md";
        const corePubDoc = "docs/core-callback-publisher.md";
        const coreRetryDoc = "docs/core-retry-consumer.md";
        await seed(
          owner,
          kbCore,
          coreRuleDoc,
          `---\ntype: Reference\ntitle: 核心退款核对规则\nstatus: stable\n---\n\n# 核心退款核对规则\n\n## 核对规则\n\n仅作人工与 Agent 核对的静态规则说明。\n`,
        );
        await seed(
          owner,
          kbCore,
          corePubDoc,
          `---\ntype: Reference\ntitle: 核心退款回调发布端\nstatus: stable\nsources:\n  - resource: ${coreRepoUri}@${coreSha}/src/refund-callback.ts\n---\n\n# 核心退款回调发布端\n\n## 主逻辑\n\nhandleCoreRefundCallback 发布 core.refund.done。\n`,
        );
        await seed(
          owner,
          kbCore,
          coreRetryDoc,
          `---\ntype: Reference\ntitle: 核心退款重试消费端\nstatus: stable\nsources:\n  - resource: ${coreRepoUri}@${coreSha}/src/refund-retry.ts\n---\n\n# 核心退款重试消费端\n\n## 消费逻辑\n\nonCoreRefundRetry 消费 core.refund.done。\n`,
        );
        for (const p of [coreRuleDoc, corePubDoc, coreRetryDoc]) {
          await owner.post(kb(kbCore, "/pages/verify"), { page: p });
        }

        const coreDomainPath = String(
          asRecord(
            (
              await owner.post(kb(kbCore, "/domains"), {
                title: "核心退款域",
                owner: "核心交易组",
                body: "## 业务边界\n\n受理退款回调并触发异步通知。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbCore, "/pages/verify"), {
          page: coreDomainPath,
          publish: true,
        });

        const coreScenarioPath = String(
          asRecord(
            (
              await owner.post(kb(kbCore, "/scenarios"), {
                title: "核心退款回调主链路",
                domain: coreDomainPath,
                owner: "核心交易组",
                body: "## 规则\n\n包含静态规则核对文档、MQ 发布消费、灰度开关与跨库场景依赖。",
                steps: [
                  {
                    action: "核对规则",
                    page: coreRuleDoc,
                    kind: "rule",
                  },
                  {
                    action: "发布核心退款完成事件",
                    page: corePubDoc,
                    kind: "event",
                    symbol: "core.refund.done",
                    direction: "publishes",
                    chainId: "core-sync",
                  },
                  {
                    action: "消费核心退款重试事件",
                    page: coreRetryDoc,
                    kind: "event",
                    symbol: "core.refund.done",
                    direction: "consumes",
                    chainId: "core-retry",
                  },
                  {
                    action: "使用跨库幂等共享能力",
                    page: sharedCap,
                    refKind: "shared_capability",
                    refKbId: kbNotify,
                    direction: "calls",
                    chainId: "core-sync",
                  },
                  {
                    action: "触发下游跨库商户通知场景",
                    page: notifyScenarioPath,
                    refKind: "scenario",
                    refKbId: kbNotify,
                    direction: "calls",
                    chainId: "core-retry",
                  },
                ],
                controls: [
                  {
                    id: "ctrl-core-v3",
                    kind: "gray_release",
                    key: "gray_core_refund_v3",
                    environments: ["prod"],
                    condition: "prod 灰度放量",
                  },
                ],
                sharedDependencies: [
                  {
                    id: "dep-core-idem",
                    kind: "shared_capability",
                    kbId: kbNotify,
                    page: sharedCap,
                    role: "跨库幂等",
                    chainId: "core-sync",
                  },
                  {
                    id: "dep-core-notify",
                    kind: "scenario",
                    kbId: kbNotify,
                    page: notifyScenarioPath,
                    role: "下游商户通知",
                    chainId: "core-retry",
                  },
                ],
                repoBaselines: [
                  {
                    repository: coreRepoUri,
                    sourceId: String(coreSrc.id),
                    commitSha: coreSha,
                    environment: "prod",
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbCore, "/pages/verify"), {
          page: coreScenarioPath,
          publish: true,
        });

        const crossGraph = S.BusinessGraphResponseSchema.parse(
          await api.get(kb(kbCore, "/business-graph?includeWorkspace=true")),
        );
        const crossEdgeTypes = new Set(crossGraph.edges.map((e) => e.type));
        for (const expectedType of S.BUSINESS_EDGE_TYPES) {
          expect(crossEdgeTypes.has(expectedType)).toBe(true);
        }
        expect(
          crossGraph.edges.some(
            (e) =>
              e.type === "calls" && e.to === `page:${kbCore}:${coreRuleDoc}`,
          ),
        ).toBe(false);

        const coreForward = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbCore, "/impact-analysis"), {
            target: coreScenarioPath,
            targetKind: "scenario",
            direction: "forward",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        expect(
          coreForward.impactedConsumers.some(
            (c) => c.path === coreRuleDoc || c.path === corePubDoc,
          ),
        ).toBe(false);
        expect(
          coreForward.impactedConsumers.some(
            (c) =>
              c.kind === "shared_capability" ||
              c.kind === "event" ||
              c.kind === "scenario",
          ),
        ).toBe(false);
        expect(
          coreForward.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "onCoreRefundRetry" &&
              c.viaEdge === "consumes" &&
              c.topic === "core.refund.done",
          ),
        ).toBe(true);
        expect(
          coreForward.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "onMerchantRefundDone" &&
              c.viaEdge === "consumes" &&
              c.topic === "core.refund.done",
          ),
        ).toBe(true);
        expect(
          coreForward.impactedConsumers.some(
            (c) =>
              c.kind === "page" &&
              c.kbId === kbNotify &&
              c.path === notifyConsumerDoc &&
              c.viaEdge === "consumes" &&
              c.topic === "core.refund.done",
          ),
        ).toBe(true);
        expect(
          coreForward.impactedScenarios.some(
            (s) => s.kbId === kbNotify && s.path === notifyScenarioPath,
          ),
        ).toBe(true);
        expect(
          coreForward.impactedSharedCapabilities.some(
            (cap) => cap.kbId === kbNotify && cap.path === sharedCap,
          ),
        ).toBe(true);

        const reverseCallersImpact = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbCore, "/impact-analysis"), {
            target: "guardRefundIdempotency",
            targetKind: "symbol",
            direction: "reverse",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        expect(
          reverseCallersImpact.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "handleCoreRefundCallback" &&
              c.viaEdge === "calls",
          ),
        ).toBe(true);
        expect(
          reverseCallersImpact.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "dispatchMerchantWebhook" &&
              c.viaEdge === "calls",
          ),
        ).toBe(true);
        expect(
          reverseCallersImpact.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "onMerchantRefundDone" &&
              c.viaEdge === "calls",
          ),
        ).toBe(true);
        expect(
          reverseCallersImpact.impactedConsumers.some(
            (c) => c.path === coreRuleDoc,
          ),
        ).toBe(false);
        expect(
          reverseCallersImpact.impactedRepos.some(
            (r) => r.repository === coreRepoUri,
          ),
        ).toBe(true);
        expect(
          reverseCallersImpact.impactedRepos.some(
            (r) => r.repository === notifyRepoUri,
          ),
        ).toBe(true);

        const reverseRetryCaller = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbCore, "/impact-analysis"), {
            target: "executeCoreRefundRetry",
            targetKind: "symbol",
            direction: "reverse",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        expect(
          reverseRetryCaller.impactedConsumers.some(
            (c) =>
              c.kind === "symbol" &&
              c.label === "onCoreRefundRetry" &&
              c.viaEdge === "calls",
          ),
        ).toBe(true);
        expect(
          reverseRetryCaller.impactedScenarios.some(
            (s) => s.kbId === kbCore && s.path === coreScenarioPath,
          ),
        ).toBe(true);
      },
    );

    test(
      "prototype-key rule sources, shared doc:// rule citations, and single-KB cross-KB rule doc sources keep accurate chain attribution without scope leakage",
      { timeout: 60_000 },
      async () => {
        const kbA = await mkKb(owner, "Graph R3 Primary KB");
        const kbB = await mkKb(owner, "Graph R3 Cross-KB Rule KB");

        const protoRuleDoc = "docs/proto-rule.md";
        const protoConstructorSource = "repo://callback-svc/constructor";
        const protoDunderSource = "repo://callback-svc/__proto__";
        const protoToStringSource = "repo://callback-svc/toString";
        const protoValueOfSource = "repo://callback-svc/valueOf";
        await seed(
          owner,
          kbA,
          protoRuleDoc,
          `---\ntype: Reference\ntitle: 原型键路径规则文档\ndescription: Rule doc citing prototype-named source paths.\nstatus: stable\nsources:\n  - resource: ${protoConstructorSource}\n  - resource: ${protoDunderSource}\n  - resource: ${protoToStringSource}\n  - resource: ${protoValueOfSource}\n---\n\n# 原型键路径规则文档\n\n## 核对条款\n\n验证 constructor、__proto__、toString、valueOf 路径键不会触发原型冲突。\n`,
        );

        const sharedDocSrc = S.DataSourceSchema.parse(
          (
            await owner.post(
              kb(kbA, "/sources"),
              {
                type: "upload",
                name: "shared-doc-rule",
                content:
                  "# Shared Doc Source\n\nCited by both scenario page and rule doc.",
              },
              201,
            )
          ).source,
        );
        const sharedDocUri = `doc://${sharedDocSrc.id}`;
        const sharedDocCanonicalUri =
          "https://git.example.test/callback-svc@11223344/src/shared-doc-rule.ts";
        await runtime.db.upsertDataSource({
          ...sharedDocSrc,
          uri: sharedDocCanonicalUri,
          metadata: {
            ...sharedDocSrc.metadata,
            externalUri: sharedDocCanonicalUri,
          },
        });

        const sharedRuleDoc = "docs/shared-doc-rule.md";
        await seed(
          owner,
          kbA,
          sharedRuleDoc,
          `---\ntype: Reference\ntitle: 共享文档来源规则\ndescription: Rule doc sharing a doc:// source with its parent scenario.\nstatus: stable\nsources:\n  - resource: ${sharedDocUri}\n---\n\n# 共享文档来源规则\n\n## 核对条款\n\n与场景页共同引用同一 doc:// 来源。\n`,
        );

        const bRuleDoc = "docs/b-rule.md";
        const bRuleSource = "repo://b-svc/src/b-rule.ts";
        await seed(
          owner,
          kbB,
          bRuleDoc,
          `---\ntype: Reference\ntitle: 跨库B规则文档\ndescription: Cross-KB rule doc owned by KB B.\nstatus: stable\nsources:\n  - resource: ${bRuleSource}\n---\n\n# 跨库B规则文档\n\n## 核对条款\n\n由 KB B 维护的跨库规则文档。\n`,
        );

        const bDocSrc = S.DataSourceSchema.parse(
          (
            await owner.post(
              kb(kbB, "/sources"),
              {
                type: "upload",
                name: "b-doc-rule",
                content:
                  "# Cross-KB Doc Source\n\nMapped to a canonical repo URI in KB B.",
              },
              201,
            )
          ).source,
        );
        const bDocUri = `doc://${bDocSrc.id}`;
        const bDocRepoUri = "repo://b-svc/src/b-doc-rule.ts";
        const bDocCanonicalUri = "github://org/b-svc@main/src/b-doc-rule.ts";
        await runtime.db.upsertDataSource({
          ...bDocSrc,
          uri: bDocRepoUri,
          metadata: {
            ...bDocSrc.metadata,
            externalUri: bDocCanonicalUri,
          },
        });

        const bDocRuleDoc = "docs/b-doc-rule.md";
        await seed(
          owner,
          kbB,
          bDocRuleDoc,
          `---\ntype: Reference\ntitle: 跨库B文档来源规则\ndescription: Cross-KB rule doc in KB B citing a doc:// source mapped to a canonical repo URI.\nstatus: stable\nsources:\n  - resource: ${bDocUri}\n---\n\n# 跨库B文档来源规则\n\n## 核对条款\n\n引用 KB B 中映射到规范仓库 URI 的 doc:// 来源。\n`,
        );

        for (const p of [protoRuleDoc, sharedRuleDoc]) {
          await owner.post(kb(kbA, "/pages/verify"), { page: p });
        }
        for (const p of [bRuleDoc, bDocRuleDoc]) {
          await owner.post(kb(kbB, "/pages/verify"), { page: p });
        }

        const domainBPath = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/domains"), {
                title: "跨库B规则域",
                owner: "平台规则组B",
                body: "## 业务边界\n\n维护 KB B 自身规则与场景。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: domainBPath,
          publish: true,
        });

        const sceneBPath = String(
          asRecord(
            (
              await owner.post(kb(kbB, "/scenarios"), {
                title: "KB B 独立规则场景",
                domain: domainBPath,
                owner: "平台规则组B",
                body: "## 规则\n\nKB B 自身消费 b-rule 文档的场景。",
                steps: [
                  {
                    action: "核对B规则",
                    page: bRuleDoc,
                    kind: "rule",
                    chainId: "b-local-chain",
                  },
                  {
                    action: "核对B文档来源规则",
                    page: bDocRuleDoc,
                    kind: "rule",
                    chainId: "b-doc-local-chain",
                  },
                ],
                chains: [
                  {
                    id: "b-local-chain",
                    name: "B本地规则链",
                    entry: "handleBLocal",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对B规则",
                        page: bRuleDoc,
                        kind: "rule",
                        chainId: "b-local-chain",
                      },
                    ],
                  },
                  {
                    id: "b-doc-local-chain",
                    name: "B本地文档来源规则链",
                    entry: "handleBDocLocal",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对B文档来源规则",
                        page: bDocRuleDoc,
                        kind: "rule",
                        chainId: "b-doc-local-chain",
                      },
                    ],
                  },
                ],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbB, "/pages/verify"), {
          page: sceneBPath,
          publish: true,
        });

        const domainAPath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/domains"), {
                title: "图谱回归验证域A",
                owner: "图谱质量组",
                body: "## 业务边界\n\n验证原型键、共享 doc:// 来源与跨库规则单库查询。",
              })
            ).page,
          ).path,
        );
        await owner.post(kb(kbA, "/pages/verify"), {
          page: domainAPath,
          publish: true,
        });

        const sceneAPath = String(
          asRecord(
            (
              await owner.post(kb(kbA, "/scenarios"), {
                title: "图谱三项回归主场景",
                domain: domainAPath,
                owner: "图谱质量组",
                body: "## 规则\n\n同时覆盖原型键来源、共享 doc:// 来源以及跨库规则文档。",
                steps: [
                  {
                    action: "核对原型键规则",
                    page: protoRuleDoc,
                    kind: "rule",
                    chainId: "proto-sync",
                  },
                  {
                    action: "核对共享来源规则",
                    page: sharedRuleDoc,
                    kind: "rule",
                    chainId: "callback-sync",
                  },
                  {
                    action: "核对跨库B规则",
                    page: bRuleDoc,
                    refKbId: kbB,
                    kind: "rule",
                    chainId: "cross-kb-sync",
                  },
                  {
                    action: "核对跨库B文档来源规则",
                    page: bDocRuleDoc,
                    refKbId: kbB,
                    kind: "rule",
                    chainId: "cross-kb-doc-sync",
                  },
                ],
                chains: [
                  {
                    id: "proto-sync",
                    name: "原型键规则核对链",
                    entry: "handleProtoRule",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对原型键规则",
                        page: protoRuleDoc,
                        kind: "rule",
                        chainId: "proto-sync",
                      },
                    ],
                  },
                  {
                    id: "callback-sync",
                    name: "共享来源回调规则链",
                    entry: "handleSharedDocRule",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对共享来源规则",
                        page: sharedRuleDoc,
                        kind: "rule",
                        chainId: "callback-sync",
                      },
                    ],
                  },
                  {
                    id: "cross-kb-sync",
                    name: "跨库规则核对链",
                    entry: "handleCrossKbRule",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对跨库B规则",
                        page: bRuleDoc,
                        refKbId: kbB,
                        kind: "rule",
                        chainId: "cross-kb-sync",
                      },
                    ],
                  },
                  {
                    id: "cross-kb-doc-sync",
                    name: "跨库文档来源规则核对链",
                    entry: "handleCrossKbDocRule",
                    kind: "sync",
                    steps: [
                      {
                        action: "核对跨库B文档来源规则",
                        page: bDocRuleDoc,
                        refKbId: kbB,
                        kind: "rule",
                        chainId: "cross-kb-doc-sync",
                      },
                    ],
                  },
                ],
              })
            ).page,
          ).path,
        );

        const initialSceneAMd = await pageMd(owner, kbA, sceneAPath);
        const existingSources = recs(
          parseFrontmatterFields(initialSceneAMd)?.sources,
        );
        const sceneAWithSharedDoc = setOkfSources(initialSceneAMd, [
          { resource: sharedDocUri },
          ...existingSources,
        ]);
        await seed(owner, kbA, sceneAPath, sceneAWithSharedDoc);
        await owner.post(kb(kbA, "/pages/verify"), {
          page: sceneAPath,
          publish: true,
        });

        const scenariosRes = await api.get(kb(kbA, "/scenarios"));
        const sceneAReport = S.ScenarioReportSchema.parse(
          recs(scenariosRes.items).find((s) => s.path === sceneAPath),
        );
        const sharedEv = sceneAReport.evidence.find(
          (ev) => ev.resource === sharedDocCanonicalUri,
        );
        expect(sharedEv?.page).toBe(sceneAPath);
        expect(sharedEv?.citations.map((c) => c.page)).toContain(sharedRuleDoc);

        const singleKbGraph = S.BusinessGraphResponseSchema.parse(
          await api.get(kb(kbA, "/business-graph")),
        );
        expect(singleKbGraph.scope.mode).toBe("kb");
        expect(singleKbGraph.scope.kbIds).toEqual([kbA]);
        expect(singleKbGraph.nodes.some((n) => n.kbId === kbB)).toBe(false);
        expect(singleKbGraph.edges.some((e) => e.kbId === kbB)).toBe(false);

        for (const target of [
          protoConstructorSource,
          "constructor",
          protoDunderSource,
          "__proto__",
          protoToStringSource,
          "toString",
          protoValueOfSource,
          "valueOf",
        ]) {
          const imp = S.ImpactAnalysisResponseSchema.parse(
            await api.post(kb(kbA, "/impact-analysis"), {
              target,
              targetKind: "file",
              direction: "reverse",
              maxDepth: 4,
            }),
          );
          const hit = imp.impactedScenarios.find(
            (s) => s.kbId === kbA && s.path === sceneAPath,
          );
          expect(hit).toBeTruthy();
          expect(hit?.affectedChains).toEqual(["proto-sync"]);
          expect(imp.impactedConsumers).toEqual([]);
        }

        for (const [target, targetKind] of [
          [sharedRuleDoc, "file"],
          [sharedDocUri, "file"],
          [sharedDocCanonicalUri, "file"],
          [sharedDocCanonicalUri, "auto"],
          ["src/shared-doc-rule.ts", "file"],
        ] as const) {
          const imp = S.ImpactAnalysisResponseSchema.parse(
            await api.post(kb(kbA, "/impact-analysis"), {
              target,
              targetKind,
              direction: "reverse",
              maxDepth: 4,
            }),
          );
          const hit = imp.impactedScenarios.find(
            (s) => s.kbId === kbA && s.path === sceneAPath,
          );
          expect(hit).toBeTruthy();
          expect(hit?.affectedChains).toEqual(["callback-sync"]);
          expect(imp.impactedConsumers).toEqual([]);
        }

        for (const [target, targetKind] of [
          [bRuleSource, "file"],
          [bRuleSource, "auto"],
          ["src/b-rule.ts", "file"],
          [bRuleDoc, "file"],
        ] as const) {
          const imp = S.ImpactAnalysisResponseSchema.parse(
            await api.post(kb(kbA, "/impact-analysis"), {
              target,
              targetKind,
              direction: "reverse",
              maxDepth: 4,
            }),
          );
          const hitA = imp.impactedScenarios.find(
            (s) => s.kbId === kbA && s.path === sceneAPath,
          );
          expect(hitA).toBeTruthy();
          expect(hitA?.affectedChains).toEqual(["cross-kb-sync"]);
          expect(imp.impactedScenarios.some((s) => s.kbId === kbB)).toBe(false);
          expect(imp.impactedDomains.some((d) => d.kbId === kbA)).toBe(true);
          expect(imp.impactedDomains.some((d) => d.kbId === kbB)).toBe(false);
          expect(imp.impactedConsumers).toEqual([]);
          expect(imp.impactedRepos.some((r) => r.kbIds.includes(kbB))).toBe(
            false,
          );
        }

        for (const [target, targetKind] of [
          [bDocCanonicalUri, "file"],
          [bDocCanonicalUri, "auto"],
          [bDocRepoUri, "file"],
          [bDocRepoUri, "auto"],
          ["src/b-doc-rule.ts", "file"],
          ["src/b-doc-rule.ts", "auto"],
          [bDocUri, "file"],
          [bDocUri, "auto"],
          [bDocRuleDoc, "file"],
        ] as const) {
          const imp = S.ImpactAnalysisResponseSchema.parse(
            await api.post(kb(kbA, "/impact-analysis"), {
              target,
              targetKind,
              direction: "reverse",
              maxDepth: 4,
            }),
          );
          const hitA = imp.impactedScenarios.find(
            (s) => s.kbId === kbA && s.path === sceneAPath,
          );
          expect(hitA).toBeTruthy();
          expect(hitA?.affectedChains).toEqual(["cross-kb-doc-sync"]);
          expect(imp.impactedScenarios.some((s) => s.kbId === kbB)).toBe(false);
          expect(imp.impactedDomains.some((d) => d.kbId === kbA)).toBe(true);
          expect(imp.impactedDomains.some((d) => d.kbId === kbB)).toBe(false);
          expect(imp.impactedConsumers).toEqual([]);
          expect(imp.impactedRepos.some((r) => r.kbIds.includes(kbB))).toBe(
            false,
          );
        }

        const workspaceCrossImpact = S.ImpactAnalysisResponseSchema.parse(
          await api.post(kb(kbA, "/impact-analysis"), {
            target: bRuleSource,
            targetKind: "file",
            direction: "reverse",
            includeWorkspace: true,
            maxDepth: 4,
          }),
        );
        expect(
          workspaceCrossImpact.impactedScenarios.find(
            (s) => s.kbId === kbA && s.path === sceneAPath,
          )?.affectedChains,
        ).toEqual(["cross-kb-sync"]);
        expect(
          workspaceCrossImpact.impactedScenarios.find(
            (s) => s.kbId === kbB && s.path === sceneBPath,
          )?.affectedChains,
        ).toEqual(["b-local-chain"]);

        for (const target of [
          bDocCanonicalUri,
          bDocRepoUri,
          "src/b-doc-rule.ts",
          bDocUri,
        ]) {
          const wsDocImpact = S.ImpactAnalysisResponseSchema.parse(
            await api.post(kb(kbA, "/impact-analysis"), {
              target,
              targetKind: "file",
              direction: "reverse",
              includeWorkspace: true,
              maxDepth: 4,
            }),
          );
          expect(
            wsDocImpact.impactedScenarios.find(
              (s) => s.kbId === kbA && s.path === sceneAPath,
            )?.affectedChains,
          ).toEqual(["cross-kb-doc-sync"]);
          expect(
            wsDocImpact.impactedScenarios.find(
              (s) => s.kbId === kbB && s.path === sceneBPath,
            )?.affectedChains,
          ).toEqual(["b-doc-local-chain"]);
          expect(wsDocImpact.impactedConsumers).toEqual([]);
        }
      },
    );
  },
);
