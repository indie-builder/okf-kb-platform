import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "e2e";
import { afterEach, describe, test } from "./fixtures.js";

type JsonRecord = Record<string, unknown>;

const tempDirs: string[] = [];
const createdKbs: Array<{ baseUrl: string; kbId: string }> = [];

function asObj(value: unknown): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected JSON object, got ${typeof value}`);
  }
  return value as JsonRecord;
}

function runGit(cwd: string, args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`,
    );
  }
  return new TextDecoder().decode(proc.stdout).trim();
}

function createTempGitRepo(
  prefix: string,
  files: Record<string, string>,
  message: string,
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  runGit(dir, ["init"]);
  runGit(dir, ["config", "user.email", "e2e-opus@okf-kb.local"]);
  runGit(dir, ["config", "user.name", "Opus E2E"]);
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", message]);
  return { dir, sha: runGit(dir, ["rev-parse", "HEAD"]) };
}

function createApi(baseUrl: string) {
  const request = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    pathname: string,
    body?: Record<string, unknown>,
  ) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers:
        body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`${method} ${pathname} failed (${res.status}): ${text}`);
    }
    return text ? asObj(JSON.parse(text)) : {};
  };

  return {
    get: (pathname: string) => request("GET", pathname),
    post: (pathname: string, body: Record<string, unknown>) =>
      request("POST", pathname, body),
    put: (pathname: string, body: Record<string, unknown>) =>
      request("PUT", pathname, body),
    async defaultWorkspaceId() {
      const data = await request("GET", "/api/v1/workspaces");
      const list = Array.isArray(data.workspaces) ? data.workspaces : [];
      const first = asObj(list[0]);
      return String(first.id);
    },
    async createKb(wsId: string, name: string) {
      const data = await request("POST", `/api/v1/workspaces/${wsId}/kbs`, {
        name,
        description: name,
        mode: "hybrid",
        language: "zh",
      });
      const kbId = String(asObj(data.kb).id);
      createdKbs.push({ baseUrl, kbId });
      return kbId;
    },
    async putAndVerifyPage(kbId: string, pagePath: string, markdown: string) {
      await request("PUT", `/api/v1/kbs/${kbId}/pages/content`, {
        path: pagePath,
        markdown,
      });
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: pagePath,
      });
    },
    async createPublishedDomain(
      kbId: string,
      title: string,
      owner: string,
      body: string,
    ) {
      const res = await request("POST", `/api/v1/kbs/${kbId}/domains`, {
        title,
        owner,
        body,
      });
      const domainPath = String(asObj(res.page).path);
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: domainPath,
        publish: true,
      });
      return domainPath;
    },
    async createPublishedScenario(
      kbId: string,
      payload: Record<string, unknown>,
    ) {
      const res = await request(
        "POST",
        `/api/v1/kbs/${kbId}/scenarios`,
        payload,
      );
      const scenarioPath = String(asObj(res.page).path);
      await request("POST", `/api/v1/kbs/${kbId}/pages/verify`, {
        page: scenarioPath,
        publish: true,
      });
      return scenarioPath;
    },
  };
}

function attachRuntimeErrorCollector() {
  const win = globalThis as unknown as {
    __e2eRuntimeErrors?: string[];
    addEventListener: (
      type: string,
      listener: (event: { message?: string; reason?: unknown }) => void,
    ) => void;
  };
  win.__e2eRuntimeErrors = [];
  win.addEventListener("error", (event) => {
    win.__e2eRuntimeErrors?.push(String(event.message ?? "window error"));
  });
  win.addEventListener("unhandledrejection", (event) => {
    win.__e2eRuntimeErrors?.push(String(event.reason ?? "unhandled rejection"));
  });
}

function readRuntimeErrors(): string[] {
  const win = globalThis as unknown as { __e2eRuntimeErrors?: string[] };
  return win.__e2eRuntimeErrors ?? [];
}

describe(
  "LiveX Opus Agent Browser Verification",
  { platforms: ["web"], tags: ["agent"] },
  () => {
    afterEach(async () => {
      for (const item of createdKbs.splice(0).reverse()) {
        await fetch(`${item.baseUrl}/api/v1/kbs/${item.kbId}`, {
          method: "DELETE",
        });
      }
      for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test(
      "P0 rich multi-chain scenario, runtime controls, cross-KB shared capability, claim bindings, repo baseline and editor",
      { timeout: 180_000 },
      async ({ agent, app, browser, screen }) => {
        await browser.setViewport({ width: 1440, height: 900 });
        await browser.addInitScript(attachRuntimeErrorCollector);

        const api = createApi(app.baseUrl);
        const wsId = await api.defaultWorkspaceId();
        const suffix = Date.now();
        const kbB = await api.createKb(wsId, `LiveX 共享能力库 ${suffix}`);
        const kbA = await api.createKb(wsId, `LiveX 支付退款核心库 ${suffix}`);

        const sharedCapPath = "shared/idempotency-guard.md";
        await api.putAndVerifyPage(
          kbB,
          sharedCapPath,
          `---\ntype: Reference\ntitle: 幂等锁共享能力\ndescription: Cross-KB distributed idempotency lock service.\nstatus: stable\ntags:\n  - shared-capability\nsources:\n  - resource: repo://platform-sdk/src/idempotency.ts\n---\n\n# 幂等锁共享能力\n\n## 能力契约\n\n提供跨知识库分布式幂等锁与重放保护。\n`,
        );

        const repo = createTempGitRepo(
          "okfkb-opus-p0-",
          {
            "src/callback-handler.ts": [
              "export function handleRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              "    return applyIdempotencyGuard(refundNo);",
              "  }",
              "  return false;",
              "}",
              "",
            ].join("\n"),
            "config/gray-release.json": JSON.stringify(
              {
                environments: ["prod-east"],
                gray_refund_v2: {
                  enabled: true,
                  environments: ["prod-east"],
                  percent: 25,
                },
              },
              null,
              2,
            ),
          },
          "Initial P0 refund-service baseline",
        );

        const sourceRes = await api.post(`/api/v1/kbs/${kbA}/sources`, {
          type: "git",
          name: "refund-service",
          uri: repo.dir,
        });
        const source = asObj(sourceRes.source);
        const repoUri = String(source.uri ?? repo.dir);

        const callbackDoc = "docs/callback-handler.md";
        const retryDoc = "docs/retry-worker.md";
        const queryDoc = "docs/active-query.md";
        await api.putAndVerifyPage(
          kbA,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调同步规则\nstatus: stable\nsources:\n  - resource: ${repoUri}@${repo.sha}/src/callback-handler.ts\n---\n\n# 退款回调同步规则\n\n## 规则\n\n同步回调必须执行幂等锁校验。\n`,
        );
        await api.putAndVerifyPage(
          kbA,
          retryDoc,
          `---\ntype: Reference\ntitle: 异步重试消费规范\nstatus: stable\n---\n\n# 异步重试消费规范\n\n## 规则\n\n退单回调失败后进入异步队列按指数退避重试。\n`,
        );
        await api.putAndVerifyPage(
          kbA,
          queryDoc,
          `---\ntype: Reference\ntitle: 超时主动查单规范\nstatus: stable\n---\n\n# 超时主动查单规范\n\n## 规则\n\n超过 15 分钟未收到终态回调时触发主动查单兜底。\n`,
        );

        const domainPath = await api.createPublishedDomain(
          kbA,
          "支付退款",
          "支付交易组",
          "## 业务边界\n\n负责渠道退款回调受理、异步重试与主动查单兜底。",
        );

        await api.createPublishedScenario(kbA, {
          title: "渠道退款回调处理",
          domain: domainPath,
          owner: "支付交易组",
          aliases: ["退款回调", "refund-callback"],
          body: "## 核心规则\n\n在 prod-east 开启 gray_refund_v2 灰度后通过跨库幂等锁保护同步回调，失败进入异步重试并在超时后触发主动查单。",
          steps: [
            {
              action: "核对同步回调幂等处理",
              page: callbackDoc,
              kind: "api",
              symbol: "handleRefundCallback",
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
              action: "执行异步退避重试",
              page: retryDoc,
              kind: "event",
              symbol: "refund.retry",
              direction: "consumes",
              chainId: "async-retry",
            },
            {
              action: "执行超时主动查单兜底",
              page: queryDoc,
              kind: "exception",
              symbol: "reconcileRefundOrder",
              chainId: "active-query",
            },
          ],
          chains: [
            {
              id: "callback-sync",
              name: "同步回调链路",
              entry: "POST /api/v2/refund/callback",
              kind: "sync",
              controlIds: ["ctrl-gray-v2"],
              steps: [
                {
                  action: "核对同步回调幂等处理",
                  page: callbackDoc,
                  kind: "api",
                  symbol: "handleRefundCallback",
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
                  condition: "下游账务写入超时",
                  targetChainId: "async-retry",
                  rationale: "转入异步队列退避重试",
                },
              ],
            },
            {
              id: "async-retry",
              name: "异步重试链路",
              entry: "mq://refund.retry",
              kind: "async",
              steps: [
                {
                  action: "执行异步退避重试",
                  page: retryDoc,
                  kind: "event",
                  symbol: "refund.retry",
                  direction: "consumes",
                  chainId: "async-retry",
                },
              ],
              branches: [
                {
                  condition: "重试耗尽仍未终态",
                  targetChainId: "active-query",
                  rationale: "切换主动查单兜底",
                },
              ],
            },
            {
              id: "active-query",
              name: "主动查单链路",
              entry: "cron://refund-active-query",
              kind: "fallback",
              condition: "回调超时 15 分钟未送达",
              steps: [
                {
                  action: "执行超时主动查单兜底",
                  page: queryDoc,
                  kind: "exception",
                  symbol: "reconcileRefundOrder",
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
              condition: "prod-east 25% 灰度启用 V2 幂等回调",
              resource: `${repoUri}@${repo.sha}/config/gray-release.json`,
              defaultValue: "true",
            },
          ],
          claimBindings: [
            {
              id: "claim-idem-1",
              statement: "重复退款回调必须通过分布式幂等锁拦截并返回 HTTP 200",
              chainId: "callback-sync",
              controlIds: ["ctrl-gray-v2"],
              resource: `${repoUri}@${repo.sha}/src/callback-handler.ts`,
              revision: repo.sha,
              environment: "prod-east",
            },
          ],
          sharedDependencies: [
            {
              id: "dep-shared-idem",
              kind: "shared_capability",
              kbId: kbB,
              page: sharedCapPath,
              role: "跨库分布式幂等锁防重",
              chainId: "callback-sync",
            },
          ],
          repoBaselines: [
            {
              repository: repoUri,
              sourceId: String(source.id),
              commitSha: repo.sha,
              environment: "prod-east",
            },
          ],
        });

        await app.open(`/projects/${wsId}/kbs/${kbA}/scenarios`);
        await expect(
          screen.getByRole("heading", { name: "渠道退款回调处理" }),
        ).toBeVisible();

        await agent.act(
          "In the Scenarios view for '渠道退款回调处理', click the '同步回调链路' tab to inspect its steps, then switch to the '异步重试链路' tab and confirm its entry and retry step are shown.",
        );

        await expect(
          screen.getByRole("tab", { name: /异步重试链路/ }),
        ).toHaveAttribute("aria-selected", "true");
        await expect(screen.getByText("执行异步退避重试")).toBeVisible();
        await expect(screen.getByText("gray_refund_v2")).toBeVisible();
        await expect(screen.getByText("幂等锁共享能力")).toBeVisible();
        await expect(screen.getByText("claim-idem-1")).toBeVisible();
        await expect(
          screen.getByText(`Commit: ${repo.sha.slice(0, 12)}`),
        ).toBeVisible();

        await agent.assert(
          "The scenario detail visibly shows the runtime control 'gray_refund_v2' for environment 'prod-east', the cross-KB shared capability dependency '幂等锁共享能力', the per-claim evidence binding 'claim-idem-1', and the pinned repository baseline commit without any error banner.",
          { explore: true },
        );

        await agent.act(
          "Click the '编辑场景' button to open the focused full-page Scenario Editor workbench (/scenarios?page=...&edit=1) and make sure the heading '编辑业务场景' and the structured sections for chains ('链路与分支'), runtime controls ('运行时开关与环境控制'), claim bindings ('逐断言依据绑定'), and cross-KB shared dependencies ('跨场景与跨库共享能力') are visible.",
        );

        await expect(browser).toHaveURL(
          new RegExp(
            `/projects/${wsId}/kbs/${kbA}/scenarios\\?(?:[^#]*&)?page=[^&]+&edit=1(?:&|$)`,
          ),
        );
        await expect(
          screen.getByRole("heading", { name: "编辑业务场景" }),
        ).toBeVisible();
        await expect(screen.getByRole("dialog")).toBeHidden();
        await expect(
          screen.getByRole("button", { name: /链路与分支/ }),
        ).toBeVisible();
        await expect(
          screen.getByRole("button", { name: /运行时开关与环境控制/ }),
        ).toBeVisible();
        await expect(
          screen.getByRole("button", { name: /逐断言依据绑定/ }),
        ).toBeVisible();
        await expect(
          screen.getByRole("button", { name: /跨场景与跨库共享能力/ }),
        ).toBeVisible();

        await agent.assert(
          "The focused full-page Scenario Editor workbench ('编辑业务场景') is open (not a modal dialog) with pre-populated structured sections for chains, runtime controls, claim bindings, and cross-KB shared capability dependencies, and has no error messages.",
          { explore: true },
        );

        const errors = await browser.evaluate(readRuntimeErrors);
        expect(errors).toEqual([]);
      },
    );

    test(
      "P1-A typed business knowledge graph, cross-KB workspace mode, and forward/reverse impact inspector",
      { timeout: 180_000 },
      async ({ agent, app, browser, screen }) => {
        await browser.setViewport({ width: 1440, height: 900 });
        await browser.addInitScript(attachRuntimeErrorCollector);

        const api = createApi(app.baseUrl);
        const wsId = await api.defaultWorkspaceId();
        const suffix = Date.now();
        const kbB = await api.createKb(wsId, `LiveX 通知共享库 ${suffix}`);
        const kbA = await api.createKb(wsId, `LiveX 退款图谱库 ${suffix}`);

        const sharedCapPath = "shared/idempotency-guard.md";
        const notifyDocPath = "docs/notify-consumer.md";
        await api.putAndVerifyPage(
          kbB,
          sharedCapPath,
          `---\ntype: Reference\ntitle: 幂等锁共享能力\ndescription: Cross-KB idempotency lock\nstatus: stable\ntags:\n  - shared-capability\n---\n\n# 幂等锁共享能力\n\n## 契约\n\n跨知识库防重锁。\n`,
        );
        await api.putAndVerifyPage(
          kbB,
          notifyDocPath,
          `---\ntype: Reference\ntitle: 商户通知消费端\nstatus: stable\n---\n\n# 商户通知消费端\n\n## 消费\n\n订阅 refund.completed 事件向商户推送终态。\n`,
        );
        const domainBPath = await api.createPublishedDomain(
          kbB,
          "平台消息通知",
          "平台基础组",
          "## 业务边界\n\n负责事件订阅与商户通知。",
        );
        const notifyScenePath = await api.createPublishedScenario(kbB, {
          title: "退款结果商户通知",
          domain: domainBPath,
          owner: "平台基础组",
          body: "## 规则\n\n消费 refund.completed 并调用幂等锁防重。",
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
        });

        const callbackDoc = "docs/callback-handler.md";
        await api.putAndVerifyPage(
          kbA,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调处理器\nstatus: stable\n---\n\n# 退款回调处理器\n\n## 主逻辑\n\nhandleRefundCallback 发布 refund.completed。\n`,
        );
        const domainAPath = await api.createPublishedDomain(
          kbA,
          "支付退款",
          "支付交易组",
          "## 业务边界\n\n负责渠道退款回调受理。",
        );
        await api.createPublishedScenario(kbA, {
          title: "退款回调处理",
          domain: domainAPath,
          owner: "支付交易组",
          body: "## 规则\n\n受 gray_refund_v2 控制，使用跨库幂等锁并触发下游通知场景。",
          steps: [
            {
              action: "发布退款完成事件",
              page: callbackDoc,
              kind: "event",
              symbol: "refund.completed",
              direction: "publishes",
              chainId: "callback-sync",
            },
            {
              action: "调用跨库幂等锁",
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
              chainId: "callback-sync",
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
                  action: "发布退款完成事件",
                  page: callbackDoc,
                  kind: "event",
                  symbol: "refund.completed",
                  direction: "publishes",
                  chainId: "callback-sync",
                },
                {
                  action: "调用跨库幂等锁",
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
                  chainId: "callback-sync",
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
              condition: "prod-east 灰度启用",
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
              chainId: "callback-sync",
            },
          ],
        });

        await app.open(`/projects/${wsId}/kbs/${kbA}/graph`);
        await expect(
          screen.getByRole("tab", { name: "业务知识图谱" }),
        ).toBeVisible();

        await agent.act(
          "Switch from '文档链接图谱' to the '业务知识图谱' tab, enable the '跨库工作区' checkbox, open the '实体列表' panel on the right, and click the '幂等锁共享能力' node to inspect its reverse impact analysis.",
        );

        await expect(
          screen.getByRole("tab", { name: "业务知识图谱" }),
        ).toHaveAttribute("aria-selected", "true");
        await expect(
          screen.getByRole("checkbox", { name: "工作区跨库图谱" }),
        ).toBeChecked();
        await expect(browser).toHaveURL(
          new RegExp(
            `/projects/${wsId}/kbs/${kbA}/graph\\?(?:[^#]*&)?mode=business(?:&[^#]*)?&scope=workspace`,
          ),
        );
        await expect(screen.getByText("正向 / 反向影响检视")).toBeVisible();
        await expect(screen.getByText("未能加载业务知识图谱")).toBeHidden();

        await agent.assert(
          "The Business Knowledge Graph is active in cross-KB workspace mode, '幂等锁共享能力' is selected, and the Forward/Reverse Impact Inspector ('正向 / 反向影响检视') displays impacted domains ('支付退款' and '平台消息通知') and impacted scenarios ('退款回调处理' and '退款结果商户通知') with no errors.",
          { explore: true },
        );

        await agent.act(
          "In the impact inspector, switch the direction to '双向' (or select the '退款回调处理' scenario and switch to '正向影响') to verify forward/bidirectional impact also renders cleanly.",
        );

        await agent.assert(
          "The impact inspector updates cleanly for the switched direction without any error alert or broken layout.",
        );

        const errors = await browser.evaluate(readRuntimeErrors);
        expect(errors).toEqual([]);
      },
    );

    test(
      "P1-B proactive full self-audit finds unregistered consumer and config drift, and candidate-branch rebase succeeds in UI",
      { timeout: 180_000 },
      async ({ agent, app, browser, screen }) => {
        await browser.setViewport({ width: 1440, height: 900 });
        await browser.addInitScript(attachRuntimeErrorCollector);

        const api = createApi(app.baseUrl);
        const wsId = await api.defaultWorkspaceId();
        const kbA = await api.createKb(
          wsId,
          `LiveX 全量自查与变基库 ${Date.now()}`,
        );

        const repo = createTempGitRepo(
          "okfkb-opus-p1b-",
          {
            "src/callback-handler.ts": [
              "export function handleRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              '    bus.publish("refund.completed", refundNo);',
              "    return true;",
              "  }",
              "  return false;",
              "}",
              "",
            ].join("\n"),
            "src/retry-worker.ts": [
              "export function onRefundRetry(evt: string) {",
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
          "Initial P1-B refund-service commit",
        );

        const sourceRes = await api.post(`/api/v1/kbs/${kbA}/sources`, {
          type: "git",
          name: "refund-service",
          uri: repo.dir,
        });
        const source = asObj(sourceRes.source);
        const repoUri = String(source.uri ?? repo.dir);

        const callbackDoc = "docs/callback-handler.md";
        const retryDoc = "docs/retry-worker.md";
        await api.putAndVerifyPage(
          kbA,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调处理器\nstatus: stable\nsources:\n  - resource: ${repoUri}@${repo.sha}/src/callback-handler.ts\n---\n\n# 退款回调处理器\n\n## 主逻辑\n\nhandleRefundCallback 发布 refund.completed 事件。\n`,
        );
        await api.putAndVerifyPage(
          kbA,
          retryDoc,
          `---\ntype: Reference\ntitle: 退款重试消费者\nstatus: stable\nsources:\n  - resource: ${repoUri}@${repo.sha}/src/retry-worker.ts\n---\n\n# 退款重试消费者\n\n## 消费逻辑\n\nonRefundRetry 订阅 refund.completed 主题。\n`,
        );

        const domainPath = await api.createPublishedDomain(
          kbA,
          "支付退款",
          "支付交易组",
          "## 业务边界\n\n负责渠道退款回调受理与异步消费。",
        );
        await api.createPublishedScenario(kbA, {
          title: "退款回调处理",
          domain: domainPath,
          owner: "支付交易组",
          body: "## 规则\n\n受 gray_refund_v2 控制并发布 refund.completed 事件。",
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
              action: "消费退款完成事件",
              page: retryDoc,
              kind: "event",
              symbol: "refund.completed",
              direction: "consumes",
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
              ],
            },
            {
              id: "retry-async",
              name: "异步消费链",
              entry: "refund.completed",
              kind: "async",
              steps: [
                {
                  action: "消费退款完成事件",
                  page: retryDoc,
                  kind: "event",
                  symbol: "refund.completed",
                  direction: "consumes",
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
              resource: `${repoUri}@${repo.sha}/config/gray-release.json`,
              defaultValue: "true",
            },
          ],
          repoBaselines: [
            {
              repository: repoUri,
              sourceId: String(source.id),
              commitSha: repo.sha,
              environment: "prod-east",
            },
          ],
        });

        writeFileSync(
          path.join(repo.dir, "src/shadow-ledger-consumer.ts"),
          [
            "export function onShadowLedgerRefund(evt: string) {",
            "  return evt;",
            "}",
            'bus.subscribe("refund.completed", onShadowLedgerRefund);',
            "",
          ].join("\n"),
        );
        writeFileSync(
          path.join(repo.dir, "config/gray-release.json"),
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
        runGit(repo.dir, ["add", "."]);
        runGit(repo.dir, [
          "commit",
          "-m",
          "Add unregistered shadow consumer and mutate gray release config",
        ]);

        await app.open(`/projects/${wsId}/kbs/${kbA}/scenarios`);
        await expect(
          screen.getByRole("heading", { name: "退款回调处理" }),
        ).toBeVisible();

        await agent.act(
          "Click the '全量自查' button in the top header to navigate to the Audits workbench (/audits), then click '执行全量自查' and wait for the audit findings to finish rendering.",
        );

        await expect(browser).toHaveURL(
          new RegExp(`/projects/${wsId}/kbs/${kbA}/audits`),
        );
        await expect(
          screen.getByRole("heading", { name: "自查与漂移" }),
        ).toBeVisible();
        await expect(
          screen.getByText("标识: onShadowLedgerRefund"),
        ).toBeVisible();
        await expect(screen.getByText("开关: gray_refund_v2")).toBeVisible();
        await expect(screen.getByText("未登记消费方").first()).toBeVisible();
        await expect(screen.getByText("配置/开关变更").first()).toBeVisible();

        await agent.assert(
          "The Audits workbench ('自查与漂移') clearly shows findings including an unregistered consumer ('未登记消费方' / 'onShadowLedgerRefund') and a config control change ('配置/开关变更' / 'gray_refund_v2'), plus a generated candidate proposal with a '复核提案' button.",
          { explore: true },
        );

        await api.put(`/api/v1/kbs/${kbA}/pages/content`, {
          path: "docs/main-advance-note.md",
          markdown:
            "---\ntype: Guide\ntitle: 主干推进记录\nstatus: stable\n---\n\n# 主干推进记录\n\n推进主分支 HEAD 以验证候选分支变基复核。\n",
        });

        await agent.act(
          "Click the '复核提案' button on the audit finding to jump directly to /review?proposalId=..., and verify the candidate-branch proposal detail is opened.",
        );

        await expect(browser).toHaveURL(
          new RegExp(`/projects/${wsId}/kbs/${kbA}/review\\?proposalId=[^&]+`),
        );
        await expect(screen.getByText("候选分支隔离提案")).toBeVisible();

        await agent.act(
          "In the /review workbench, click the '变基复核' button for the candidate-branch proposal and wait for the rebase result to appear.",
        );

        await expect(screen.getByText(/变基成功/)).toBeVisible();
        await expect(screen.getByText(/已复核/)).toBeVisible();

        await agent.assert(
          "In the /review workbench, the candidate-branch proposal confirms the rebase succeeded ('变基成功') and shows the re-verified status ('已复核') with no conflicts or error alerts.",
        );

        const approveBtn = screen.getByRole("button", { name: "批准合入" });
        await expect(approveBtn).toBeVisible();
        await expect(approveBtn).toHaveAttribute(
          "data-agent-confirm",
          /批准并合入/,
        );
        await approveBtn.click();

        await expect(screen.getByText(/已合入/).first()).toBeVisible();
        const returnToScenarioBtn = screen
          .getByRole("button", { name: "回到场景" })
          .first();
        await expect(returnToScenarioBtn).toBeVisible();
        await returnToScenarioBtn.click();

        await expect(browser).toHaveURL(
          new RegExp(`/projects/${wsId}/kbs/${kbA}/scenarios`),
        );
        await expect(
          screen.getByRole("heading", { name: "退款回调处理" }),
        ).toBeVisible();

        const errors = await browser.evaluate(readRuntimeErrors);
        expect(errors).toEqual([]);
      },
    );

    test(
      "P1-C 4-level routing eval matrix, 3-arm benchmark comparison with 7-stage trace, and targeted rerun UI",
      { timeout: 180_000 },
      async ({ agent, app, browser, screen }) => {
        await browser.setViewport({ width: 1440, height: 900 });
        await browser.addInitScript(attachRuntimeErrorCollector);

        const api = createApi(app.baseUrl);
        const wsId = await api.defaultWorkspaceId();
        const kbId = await api.createKb(
          wsId,
          `LiveX 路由评测与基准库 ${Date.now()}`,
        );

        const repo = createTempGitRepo(
          "okfkb-opus-p1c-",
          {
            "src/callback-handler.ts": [
              "export function handleRefundCallback(refundNo: string) {",
              '  if (isGrayEnabled("gray_refund_v2")) {',
              "    return acquireIdempotencyLock(refundNo);",
              "  }",
              "  return fallbackLegacyRefund(refundNo);",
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
          "Seed P1-C benchmark repo",
        );

        const sourceRes = await api.post(`/api/v1/kbs/${kbId}/sources`, {
          type: "git",
          name: "refund-service",
          uri: repo.dir,
        });
        const source = asObj(sourceRes.source);
        const repoUri = String(source.uri ?? repo.dir);

        const callbackDoc = "docs/refund-callback-impl.md";
        await api.putAndVerifyPage(
          kbId,
          callbackDoc,
          `---\ntype: Reference\ntitle: 退款回调服务实现\nstatus: stable\nsources:\n  - resource: repo://src/callback-handler.ts\n---\n\n# 退款回调服务实现\n\n## 实现入口\n\nhandleRefundCallback 负责渠道退款回调接入与锁获取。\n`,
        );

        const domainPath = await api.createPublishedDomain(
          kbId,
          "支付退款",
          "支付交易组",
          "## 边界\n\nDOMAIN-BOUNDARY-SAFE: 支付退款域严禁跳过回调幂等校验直接修改财务账目。",
        );

        const refundScenePath = await api.createPublishedScenario(kbId, {
          title: "渠道退款回调处理",
          domain: domainPath,
          owner: "支付交易组",
          aliases: ["退款回调幂等", "refund-callback"],
          body: "SCENARIO-ONLY-IDEMPOTENCY-LOCK: 重复回调必须返回 HTTP 200 且严禁二次扣减可退余额。\n\n## 回调处理规则\n\n在 prod-east 灰度开启 gray_refund_v2 后进入 callback-sync 主链路。",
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
              sourceId: String(source.id),
              commitSha: repo.sha,
              environment: "prod-east",
            },
          ],
        });

        await api.post(`/api/v1/kbs/${kbId}/scenarios/evaluate`, {
          name: "LiveX 四层路由基线评测",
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
        });

        const fxSceneExpected = "wiki/synthesis/支付退款/跨境换汇退款.md";
        const fxFact = "CROSS-BORDER-FX-LOCK: 跨境退款汇率锁定窗口为 30 分钟";

        await api.post(`/api/v1/kbs/${kbId}/benchmarks/run`, {
          name: "LiveX 三组交付对照基准",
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
          ],
        });

        const fxDoc = "docs/cross-border-fx.md";
        await api.putAndVerifyPage(
          kbId,
          fxDoc,
          `---\ntype: Guide\ntitle: 跨境换汇退款规范\ndescription: Cross-border FX refund rules.\nstatus: stable\n---\n\n# 跨境换汇退款规范\n\n## 汇率锁定\n\n${fxFact}。超期后按实时牌价重新锁汇。\n`,
        );
        await api.createPublishedScenario(kbId, {
          title: "跨境换汇退款",
          domain: domainPath,
          owner: "支付交易组",
          aliases: ["跨境换汇退款汇率锁定窗口"],
          body: `${fxFact}。\n\n## 换汇规则\n\n按交易发生时锁定的中间价退回。`,
          steps: [{ action: "核对跨境换汇退款规范", page: fxDoc }],
        });

        await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
        await expect(
          screen.getByRole("heading", { name: "渠道退款回调处理" }),
        ).toBeVisible();

        await agent.act(
          "Click the '任务评测' button in the header to navigate to the full-page Evals workbench (/evals), ensure the '历史记录' sub-tab is active under '四层路由评测', and click 'LiveX 四层路由基线评测' to view the 4-level routing evaluation matrix.",
        );

        await expect(browser).toHaveURL(
          new RegExp(`/projects/${wsId}/kbs/${kbId}/evals`),
        );
        await expect(
          screen.getByRole("heading", { name: "评测与基准" }),
        ).toBeVisible();
        await expect(screen.getByText("四层路由评分矩阵")).toBeVisible();
        await expect(
          screen.getByRole("cell", { name: "业务域" }),
        ).toBeVisible();
        await expect(screen.getByRole("cell", { name: "场景" })).toBeVisible();
        await expect(screen.getByRole("cell", { name: "仓库" })).toBeVisible();
        await expect(
          screen.getByRole("cell", { name: "核心链路" }),
        ).toBeVisible();

        await agent.assert(
          "The full-page Evals workbench ('评测与基准') displays the 4-level routing matrix ('四层路由评分矩阵') showing precision, recall, and F1 for 业务域, 场景, 仓库, and 核心链路.",
          { explore: true },
        );

        await agent.act(
          "Switch to the '交付基准对照' tab, ensure '基准历史与详情' is active, click 'LiveX 三组交付对照基准' in the benchmark history list, and select the '跨境换汇退款汇率锁定' (task-uncovered-missing-kb) task (or click its '检查轨迹' button) so its 7-stage execution trace and missing_knowledge divergence are visible.",
        );

        await expect(browser).toHaveURL(
          new RegExp(
            `/projects/${wsId}/kbs/${kbId}/evals\\?(?:[^#]*&)?tab=benchmark`,
          ),
        );
        await expect(
          screen.getByText("数据集 · ds-livex-2026.1"),
        ).toBeVisible();
        await expect(screen.getByText("被测系统 · sut-1.0.0")).toBeVisible();
        await expect(screen.getByText("测评器 · eval-1.0.0")).toBeVisible();
        await expect(
          screen.getByText("missing_knowledge").first(),
        ).toBeVisible();

        await agent.assert(
          "The 3-arm benchmark comparison view displays version tags (ds-livex-2026.1, sut-1.0.0, eval-1.0.0), the 3-arm table (无知识库, RAG, 场景知识库), the 7-stage execution trace inspector (understand/route/retrieve/verify/plan/code/test), and the missing_knowledge ('缺资料') root-cause pill.",
          { explore: true },
        );

        await agent.act(
          "Click the '复跑受影响任务' button, check the '缺资料' (missing_knowledge) root-cause filter checkbox, and click '确认复跑受影响任务', then wait until the rerun result ('复跑记录') finishes loading.",
        );

        await expect(screen.getByText("复跑记录")).toBeVisible();
        await expect(screen.getByText("父运行关联")).toBeVisible();
        await expect(screen.getByText("本次复跑").first()).toBeVisible();

        await agent.assert(
          "The targeted benchmark rerun completed cleanly in the UI, displaying the new rerun record ('复跑记录') linked to its parent run ('父运行关联') with updated scores and no error alerts.",
          { explore: true },
        );

        const errors = await browser.evaluate(readRuntimeErrors);
        expect(errors).toEqual([]);
      },
    );
  },
);
