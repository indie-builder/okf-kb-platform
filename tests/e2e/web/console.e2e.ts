import { expect } from "e2e";
import {
  afterEach,
  asObj,
  cleanupCreatedKbs,
  createApi,
  describe,
  test,
} from "./fixtures.js";

describe("web console", { platforms: ["web"] }, () => {
  afterEach(async () => {
    await cleanupCreatedKbs();
  });

  test("loads workspace knowledge base list without errors", async ({
    app,
    browser,
    screen,
  }) => {
    const api = createApi(app.baseUrl);
    const wsId = await api.defaultWorkspaceId();
    await app.open("/");
    await expect(browser).toHaveURL(/\/projects\/[^/]+\/kbs/);
    await expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "新建知识库" }),
    ).toBeHidden();
    const provisionCallout = screen.getByRole("region", {
      name: "外围自动同步接入",
    });
    await expect(provisionCallout).toBeVisible();
    await expect(
      provisionCallout.getByRole("heading", { name: "外围自动同步接入" }),
    ).toBeVisible();
    await expect(
      provisionCallout.getByText(
        `okfkb sync provision github --workspace ${wsId} --repo-url <repo> --wait`,
      ),
    ).toBeVisible();
    await expect(
      provisionCallout.getByText(
        `okfkb sync provision web-crawl --workspace ${wsId} --seed-url <url> --wait`,
      ),
    ).toBeVisible();
    await expect(screen.getByText("无法连接认证服务")).toBeHidden();
    await expect(screen.getByText("知识库列表加载失败")).toBeHidden();
  });

  test("displays API-seeded knowledge base in wiki reader and read-only telemetry views", async ({
    app,
    browser,
    screen,
  }) => {
    const api = createApi(app.baseUrl);
    const wsId = await api.defaultWorkspaceId();
    const kbName = `Web E2E 只读遥测库 ${Date.now()}`;
    const kbId = await api.createKb(wsId, kbName);
    await api.putAndVerifyPage(
      kbId,
      "docs/overview.md",
      "---\ntype: Guide\ntitle: 知识库概览\nstatus: stable\n---\n\n# 知识库概览\n\n通过 REST API 预置的只读文档示例。\n",
    );

    await app.open(`/projects/${wsId}/kbs`);
    const kbButton = screen.getByRole("button", { name: kbName });
    await expect(kbButton).toBeVisible();
    await kbButton.click();

    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/wiki`),
    );
    await expect(
      screen.getByRole("button", { name: "切换当前知识库" }),
    ).toContainText(kbName);
    await expect(
      screen.getByRole("heading", { name: "知识库概览" }),
    ).toBeVisible();
    await expect(screen.getByRole("button", { name: "新建文档" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "编辑正文" })).toBeHidden();

    await app.open(`/projects/${wsId}/kbs/${kbId}/sync`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/sync`),
    );
    await expect(
      screen.getByRole("heading", { name: "同步连接" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("region", { name: "CLI 与 MCP 同步接入" }),
    ).toBeVisible();
    await expect(screen.getByRole("button", { name: "添加连接" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "新建连接" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "编辑配置" })).toBeHidden();

    await app.open(`/projects/${wsId}/kbs/${kbId}/sources`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/sources`),
    );
    await expect(
      screen.getByRole("heading", { name: "原始资料" }),
    ).toBeVisible();
    await expect(screen.getByText("当前知识库暂无原始资料")).toBeVisible();
    await expect(screen.getByRole("button", { name: "上传文件" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "添加资料" })).toBeHidden();
    await expect(
      screen.getByRole("button", { name: "立即增量编译" }),
    ).toBeHidden();

    await app.open(`/projects/${wsId}/kbs/${kbId}/jobs`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/jobs`),
    );
    await expect(
      screen.getByRole("heading", { name: "编译任务" }),
    ).toBeVisible();
    await expect(screen.getByText("暂无编译任务记录")).toBeVisible();
    await expect(screen.getByRole("button", { name: "增量编译" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "全量编译" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "启动编译" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "重新编译" })).toBeHidden();

    await screen.getByRole("button", { name: `返回 ${kbName}` }).click();
    await screen.getByRole("button", { name: "返回工作区知识库列表" }).click();
    await expect(browser).toHaveURL(new RegExp(`/projects/${wsId}/kbs$`));
    await expect(screen.getByRole("button", { name: kbName })).toBeVisible();
  });

  test("switches to Business Knowledge Graph, runs Audits workbench with deep-link reload, and navigates to Impact and Evals workbenches", async ({
    app,
    browser,
    screen,
  }) => {
    await browser.addInitScript(() => {
      type RegisteredTool = {
        name: string;
        execute: (input?: unknown) => Promise<unknown>;
      };
      const registered: RegisteredTool[] = [];
      const doc = document as Document & {
        modelContext?: {
          registerTool: (
            tool: RegisteredTool,
            options?: unknown,
          ) => Promise<void>;
        };
      };
      if (doc.modelContext) {
        const originalRegister = doc.modelContext.registerTool.bind(
          doc.modelContext,
        );
        doc.modelContext.registerTool = async (
          tool: RegisteredTool,
          options?: unknown,
        ) => {
          registered.push(tool);
          return originalRegister(tool, options);
        };
      } else {
        Object.defineProperty(doc, "modelContext", {
          configurable: true,
          value: {
            registerTool: async (tool: RegisteredTool) => {
              registered.push(tool);
            },
          },
        });
      }
      (window as Window & { __webMcpTools?: RegisteredTool[] }).__webMcpTools =
        registered;
    });

    const api = createApi(app.baseUrl);
    const wsId = await api.defaultWorkspaceId();
    const kbName = `Web E2E LiveX 业务图谱库 ${Date.now()}`;
    const kbId = await api.createKb(wsId, kbName);

    const sourceRes = await api.post(`/api/v1/kbs/${kbId}/sources`, {
      type: "upload",
      name: "refund-callback-spec.md",
      content:
        "# 退款回调接口规范\n\n退款回调必须先验签，再校验幂等锁后入账。\n",
    });
    const source = asObj(sourceRes.source);
    const sourceUri = String(source.uri ?? `doc://${String(source.id)}`);

    await api.putAndVerifyPage(
      kbId,
      "docs/refund-rule.md",
      `---\ntype: Guide\ntitle: 退款回调规则\nstatus: stable\nsources:\n  - resource: ${sourceUri}\n---\n\n# 退款回调规则\n\n## 规则\n\n退款回调必须验签后入账。\n`,
    );

    const domainPath = await api.createPublishedDomain(
      kbId,
      "支付退款",
      "支付交易组",
      "## 业务边界\n\n负责渠道退款回调处理。",
    );

    const scenarioPath = await api.createPublishedScenario(kbId, {
      title: "渠道退款回调",
      domain: domainPath,
      owner: "支付交易组",
      body: "## 核心规则\n\n同步回调启用幂等校验。",
      steps: [{ action: "核对退款回调规则", page: "docs/refund-rule.md" }],
      chains: [
        {
          id: "callback-sync",
          name: "同步回调链路",
          entry: "POST /api/v2/refund/callback",
          kind: "sync",
          steps: [{ action: "核对退款回调规则", page: "docs/refund-rule.md" }],
        },
      ],
      controls: [
        {
          id: "ctrl-gray",
          kind: "gray_release",
          key: "gray_refund_v2",
          environments: ["prod-east"],
          condition: "prod-east 灰度启用",
        },
      ],
    });
    expect(scenarioPath).toContain("渠道退款回调");

    await app.open(`/projects/${wsId}/kbs/${kbId}/graph`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/graph`),
    );
    const bizTab = screen.getByRole("tab", { name: "业务知识图谱" });
    await expect(bizTab).toBeVisible();
    await bizTab.click();
    await expect(bizTab).toHaveAttribute("aria-selected", "true");
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/graph\\?(?:[^#]*&)?mode=business(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "业务知识图谱" }),
    ).toBeVisible();
    await expect(screen.getByText("未能加载业务知识图谱")).toBeHidden();

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/scenarios`),
    );
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();

    const impactBtn = screen.getByRole("button", { name: "变更影响" });
    await expect(impactBtn).toBeVisible();
    await impactBtn.click();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/graph\\?(?:[^#]*&)?mode=business(?:&[^#]*)?&target=[^&]+`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "业务知识图谱" }),
    ).toBeVisible();
    await expect(screen.getByText("正向 / 反向影响检视")).toBeVisible();
    await expect(screen.getByText("未能加载业务知识图谱")).toBeHidden();

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/scenarios`),
    );
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();

    const auditBtn = screen.getByRole("button", { name: "全量自查" });
    await expect(auditBtn).toBeVisible();
    await auditBtn.click();

    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/audits`),
    );
    await expect(
      screen.getByRole("heading", { name: "自查与漂移" }),
    ).toBeVisible();
    await screen.getByRole("button", { name: "执行全量自查" }).first().click();
    await expect(
      screen.getByText(
        "本次扫描未发现未登记消费方、配置开关漂移或仓库基线落后问题。",
      ),
    ).toBeVisible();
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/audits\\?auditId=[^&]+`),
    );
    const auditUrl = await browser.url();
    const auditIdMatch = /[?&]auditId=([^&]+)/u.exec(auditUrl);
    expect(auditIdMatch).not.toBeNull();
    const auditId = auditIdMatch![1]!.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/audits\\?auditId=${auditId}(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "自查与漂移" }),
    ).toBeVisible();
    await expect(
      screen.getByText(
        "本次扫描未发现未登记消费方、配置开关漂移或仓库基线落后问题。",
      ),
    ).toBeVisible();

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/scenarios`),
    );
    const evalBtn = screen.getByRole("button", { name: "任务评测" });
    await expect(evalBtn).toBeVisible();
    await evalBtn.click();

    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/evals(?:\\?|$)`),
    );
    await expect(
      screen.getByRole("heading", { name: "评测与基准" }),
    ).toBeVisible();

    const benchmarkTab = screen.getByRole("tab", { name: /交付基准对照/ });
    await expect(benchmarkTab).toBeVisible();
    await benchmarkTab.click();
    await expect(benchmarkTab).toHaveAttribute("aria-selected", "true");
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/evals\\?(?:[^#]*&)?tab=benchmark(?:&|$)`,
      ),
    );

    const quickEvalSection = screen.getByRole("region", {
      name: "快速评测与已保存评测集",
    });
    await expect(quickEvalSection).toBeVisible();
    await expect(quickEvalSection.getByText("快速评测与评测集")).toBeVisible();
    const quickRoutingBtn = quickEvalSection.getByRole("button", {
      name: "一键生成并运行路由冒烟评测",
    });
    const quickBenchBtn = quickEvalSection.getByRole("button", {
      name: "按需运行上下文与规划基准评测",
    });
    await expect(quickRoutingBtn).toBeVisible();
    await expect(quickRoutingBtn).toHaveAttribute(
      "data-agent-confirm",
      /自动生成路由冒烟评测集/,
    );
    await expect(quickBenchBtn).toBeVisible();
    await expect(quickBenchBtn).toHaveAttribute(
      "data-agent-confirm",
      /自动生成上下文与规划基准评测集/,
    );
    await expect(quickEvalSection.getByText(/尚无已保存评测集/)).toBeVisible();
    await expect(
      screen.getByRole("tab", { name: "新建基准对照" }),
    ).toBeHidden();
    await expect(
      screen.getByRole("tab", { name: "新建路由评测" }),
    ).toBeHidden();
    await expect(screen.getByLabel("数据集版本")).toBeHidden();
    await expect(screen.getByLabel("被测系统版本")).toBeHidden();
    await expect(screen.getByLabel("测评器版本")).toBeHidden();

    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/evals\\?(?:[^#]*&)?tab=benchmark(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "评测与基准" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("tab", { name: /交付基准对照/ }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      screen.getByRole("region", { name: "快速评测与已保存评测集" }),
    ).toBeVisible();

    await app.open(
      `/projects/${wsId}/kbs/${kbId}/graph?mode=business&target=${encodeURIComponent(scenarioPath)}&impactDepth=4`,
    );
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/graph\\?(?:[^#]*&)?mode=business(?:&[^#]*)?&impactDepth=4(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "业务知识图谱" }),
    ).toBeVisible();
    await expect(screen.getByText("正向 / 反向影响检视")).toBeVisible();
    await expect(
      screen.getByRole("combobox", { name: "影响分析跳数" }),
    ).toContainText("4 跳");

    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/graph\\?(?:[^#]*&)?mode=business(?:&[^#]*)?&impactDepth=4(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "业务知识图谱" }),
    ).toBeVisible();
    await expect(screen.getByText("正向 / 反向影响检视")).toBeVisible();
    await expect(
      screen.getByRole("combobox", { name: "影响分析跳数" }),
    ).toContainText("4 跳");

    await app.open(
      `/projects/${wsId}/kbs/${kbId}/evals?tab=benchmark&runId=missing-run-id-check`,
    );
    await expect(
      screen.getByRole("heading", { name: "评测与基准" }),
    ).toBeVisible();
    await expect(screen.getByText("无法打开该交付基准记录")).toBeVisible();
    const benchRequestCounts = await browser.evaluate(async () => {
      const countRequests = () =>
        performance
          .getEntriesByType("resource")
          .filter((entry) =>
            entry.name.includes("/benchmarks/missing-run-id-check"),
          ).length;
      const before = countRequests();
      await new Promise((resolve) => setTimeout(resolve, 400));
      const after = countRequests();
      return { before, after };
    });
    expect(benchRequestCounts.before).toBeGreaterThanOrEqual(1);
    expect(benchRequestCounts.before).toBeLessThanOrEqual(2);
    expect(benchRequestCounts.after).toBe(benchRequestCounts.before);
    const backBenchBtn = screen.getByRole("button", { name: "返回基准列表" });
    await expect(backBenchBtn).toBeVisible();
    await backBenchBtn.click();
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/evals\\?tab=benchmark$`),
    );
    await expect(screen.getByText("尚未产生交付基准对照")).toBeVisible();

    await app.open(`/projects/${wsId}/kbs/${kbId}/ledgers`);
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/ledgers(?:\\?|$)`),
    );
    await expect(
      screen.getByRole("heading", { name: "核验台账" }),
    ).toBeVisible();
    await expect(screen.getByText("暂无核验台账")).toBeVisible();

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
    const ledgersBtn = screen.getByRole("button", { name: "核验台账" });
    await expect(ledgersBtn).toBeVisible();
    await ledgersBtn.click();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/ledgers\\?(?:[^#]*&)?scenario=[^&]+`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "核验台账" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "清除场景筛选" }),
    ).toBeVisible();
    await expect(screen.getByText("未找到匹配的核验台账")).toBeVisible();

    const createdLedger = await api.post(`/api/v1/kbs/${kbId}/ledgers`, {
      taskKey: "refund-callback-verify-e2e",
      scenarioPath,
      environment: "prod-east",
    });
    const ledgerId = String(createdLedger.id);
    await api.post(`/api/v1/kbs/${kbId}/ledgers/${ledgerId}/events`, {
      op: "mark_visited",
      targetKind: "resource",
      target: "docs/refund-rule.md#L1-L20",
    });
    await api.post(`/api/v1/kbs/${kbId}/ledgers/${ledgerId}/events`, {
      op: "mark_visited",
      targetKind: "resource",
      target: "repo://refund-service/src/callback.ts#L10-L30",
    });
    await api.post(`/api/v1/kbs/${kbId}/ledgers/${ledgerId}/events`, {
      op: "confirm_fact",
      statement: "退款回调必须完成验签并执行幂等锁校验",
      chainId: "callback-sync",
      resource: "docs/refund-rule.md",
      environment: "prod-east",
    });
    const gapRes = await api.post(
      `/api/v1/kbs/${kbId}/ledgers/${ledgerId}/events`,
      {
        op: "report_gap",
        question: "缺少退款回调超时重入的兜底重试策略说明",
        scope: "异步重试死信队列处理",
      },
    );
    const gapRequestId = String(gapRes.createdRequestId ?? "");
    await api.post(`/api/v1/kbs/${kbId}/ledgers/${ledgerId}/events`, {
      op: "record_contradiction",
      claimA: "同步回调在 prod-east 启用 25% 灰度",
      claimB: "线上配置中心显示 prod-east 灰度比例为 100%",
      resourceA: "docs/refund-rule.md",
      resourceB: "repo://refund-service/config/gray.json",
    });
    expect(ledgerId).toBeTruthy();
    expect(gapRequestId).toBeTruthy();

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
    await screen.getByRole("button", { name: "核验台账" }).click();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/ledgers\\?(?:[^#]*&)?scenario=[^&]+`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "核验台账" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("heading", { name: "refund-callback-verify-e2e" }),
    ).toBeVisible();
    await expect(screen.getByText("证据 2/12")).toBeVisible();
    await expect(screen.getByText("2 / 12").first()).toBeVisible();
    await expect(
      screen.getByText("退款回调必须完成验签并执行幂等锁校验"),
    ).toBeVisible();
    await expect(
      screen.getByText("线上配置中心显示 prod-east 灰度比例为 100%", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(screen.getByText("异步重试死信队列处理")).toBeVisible();

    await screen
      .getByRole("button", { name: /refund-callback-verify-e2e/ })
      .click();
    const escapedLedgerId = ledgerId.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/ledgers\\?(?:[^#]*&)?ledgerId=${escapedLedgerId}(?:&|$)`,
      ),
    );
    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/ledgers\\?(?:[^#]*&)?ledgerId=${escapedLedgerId}(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "核验台账" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("heading", { name: "refund-callback-verify-e2e" }),
    ).toBeVisible();
    await expect(screen.getByText("2 / 12").first()).toBeVisible();
    await expect(
      screen.getByText("退款回调必须完成验签并执行幂等锁校验"),
    ).toBeVisible();
    await expect(
      screen.getByText("线上配置中心显示 prod-east 灰度比例为 100%", {
        exact: true,
      }),
    ).toBeVisible();

    const ledgerWebMcp = await browser.evaluate(async () => {
      const tools =
        (
          window as Window & {
            __webMcpTools?: Array<{
              name: string;
              execute: (input?: unknown) => Promise<unknown>;
            }>;
          }
        ).__webMcpTools ?? [];
      const toolNames = tools.map((t) => t.name).sort();
      const snapshotTool = tools.find((t) => t.name === "snapshot");
      const snapshot = snapshotTool ? await snapshotTool.execute() : null;
      const items = Array.isArray(snapshot)
        ? (snapshot as Array<{ label?: string; confirm?: string }>)
        : [];
      const subNavLabels = Array.from(
        document.querySelectorAll('nav[aria-label="治理"] a'),
      ).map((el) => el.textContent?.trim() ?? "");
      return {
        toolNames,
        snapshotLabels: items.map((item) => item.label ?? ""),
        subNavLabels,
      };
    });
    expect(ledgerWebMcp.toolNames).toEqual(["act", "query", "snapshot"]);
    expect(ledgerWebMcp.subNavLabels.some((t) => t.includes("修订提案"))).toBe(
      true,
    );
    expect(ledgerWebMcp.subNavLabels.some((t) => t.includes("核验台账"))).toBe(
      true,
    );
    expect(ledgerWebMcp.subNavLabels.some((t) => t.includes("知识需求"))).toBe(
      true,
    );
    expect(
      ledgerWebMcp.snapshotLabels.some((label) => label.includes("核验台账")),
    ).toBe(true);
    expect(
      ledgerWebMcp.snapshotLabels.some((label) => label.includes("知识需求")),
    ).toBe(true);

    const gapReqButton = screen.getByRole("button", { name: gapRequestId });
    await expect(gapReqButton).toBeVisible();
    await gapReqButton.click();
    const escapedGapReqId = gapRequestId.replace(
      /[.*+?^${}()|[\]\\]/gu,
      "\\$&",
    );
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/requests\\?(?:[^#]*&)?requestId=${escapedGapReqId}(?:&|$)`,
      ),
    );
    await expect(screen.getByText(/已定位(?:知识)?工单/)).toBeVisible();
    await expect(
      screen.getByText(/缺少退款回调超时重入的兜底重试策略说明/),
    ).toBeVisible();

    await api.putAndVerifyPage(
      kbId,
      "docs/refund-rule.md",
      `---\ntype: Guide\ntitle: 退款回调规则\nstatus: stable\nsources:\n  - resource: ${sourceUri}\n---\n\n# 退款回调规则\n\n## 规则\n\n退款回调必须验签并通过幂等校验后入账。\n`,
    );

    await app.open(
      `/projects/${wsId}/kbs/${kbId}/scenarios?page=${encodeURIComponent(scenarioPath)}&edit=1`,
    );
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/scenarios\\?(?:[^#]*&)?page=[^&]+$`,
      ),
    );
    expect(await browser.url()).not.toContain("edit=1");
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("heading", { name: "编辑业务场景" }),
    ).toBeHidden();

    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/scenarios\\?(?:[^#]*&)?page=[^&]+$`,
      ),
    );
    expect(await browser.url()).not.toContain("edit=1");
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
    await expect(screen.getByRole("button", { name: "新建场景" })).toBeHidden();
    await expect(screen.getByRole("button", { name: "编辑场景" })).toBeHidden();
    await expect(
      screen.getByRole("button", { name: "新建业务域" }),
    ).toBeHidden();

    const scenarioReaderWebMcp = await browser.evaluate(async () => {
      const tools =
        (
          window as Window & {
            __webMcpTools?: Array<{
              name: string;
              execute: (input?: unknown) => Promise<unknown>;
            }>;
          }
        ).__webMcpTools ?? [];
      const snapshotTool = tools.find((t) => t.name === "snapshot");
      const snapshot = snapshotTool ? await snapshotTool.execute() : null;
      const items = Array.isArray(snapshot)
        ? (snapshot as Array<{ label?: string; confirm?: string }>)
        : [];
      return {
        toolNames: tools.map((t) => t.name).sort(),
        snapshotLabels: items.map((item) => item.label ?? ""),
      };
    });
    expect(scenarioReaderWebMcp.toolNames).toEqual([
      "act",
      "query",
      "snapshot",
    ]);
    expect(
      scenarioReaderWebMcp.snapshotLabels.some((label) =>
        label.includes("全量自查"),
      ),
    ).toBe(true);
    expect(
      scenarioReaderWebMcp.snapshotLabels.some((label) =>
        label.includes("变更影响"),
      ),
    ).toBe(true);
    expect(
      scenarioReaderWebMcp.snapshotLabels.some((label) =>
        label.includes("任务评测"),
      ),
    ).toBe(true);
    expect(
      scenarioReaderWebMcp.snapshotLabels.some((label) =>
        ["新建场景", "编辑场景", "新建业务域"].includes(label),
      ),
    ).toBe(false);

    const viewEvidenceBtn = screen
      .getByRole("button", { name: "查看原文" })
      .first();
    await expect(viewEvidenceBtn).toBeVisible();
    await viewEvidenceBtn.click();
    const evidenceDialog = screen.getByRole("dialog");
    await expect(evidenceDialog).toBeVisible();
    await expect(
      evidenceDialog.getByText("退款回调必须先验签，再校验幂等锁后入账。"),
    ).toBeVisible();
    await evidenceDialog.getByRole("button", { name: "关闭原始依据" }).click();
    await expect(evidenceDialog).toBeHidden();

    const reverifyBtn = screen.getByRole("button", { name: "重新核验" });
    await expect(reverifyBtn).toBeVisible();
    await reverifyBtn.click();
    const verifyDialog = screen.getByRole("dialog");
    await expect(verifyDialog).toBeVisible();
    const confirmVerifyBtn = verifyDialog.getByRole("button", {
      name: "确认核验",
    });
    await expect(confirmVerifyBtn).toBeVisible();
    await expect(confirmVerifyBtn).toHaveAttribute(
      "data-agent-confirm",
      /重新核验业务场景「渠道退款回调」/,
    );

    const verifyWebMcp = await browser.evaluate(async () => {
      const tools =
        (
          window as Window & {
            __webMcpTools?: Array<{
              name: string;
              execute: (input?: unknown) => Promise<unknown>;
            }>;
          }
        ).__webMcpTools ?? [];
      const snapshotTool = tools.find((t) => t.name === "snapshot");
      const snapshot = snapshotTool ? await snapshotTool.execute() : null;
      const items = Array.isArray(snapshot)
        ? (snapshot as Array<{ label?: string; confirm?: string }>)
        : [];
      const confirmAttrs = Array.from(
        document.querySelectorAll("[data-agent-confirm]"),
      ).map((el) => el.getAttribute("data-agent-confirm") ?? "");
      return {
        toolNames: tools.map((t) => t.name).sort(),
        confirmAttrs,
        snapshotConfirms: items
          .map((item) => item.confirm ?? "")
          .filter(Boolean),
      };
    });
    expect(verifyWebMcp.toolNames).toEqual(["act", "query", "snapshot"]);
    expect(
      verifyWebMcp.confirmAttrs.some((text) => text.includes("渠道退款回调")),
    ).toBe(true);
    expect(
      verifyWebMcp.snapshotConfirms.some((text) =>
        text.includes("渠道退款回调"),
      ),
    ).toBe(true);

    await verifyDialog.getByRole("button", { name: "关闭核验" }).click();
    await expect(verifyDialog).toBeHidden();
  });
});
