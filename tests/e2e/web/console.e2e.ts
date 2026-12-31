import { expect } from "e2e";
import { describe, test } from "./fixtures.js";

describe("web console", { platforms: ["web"] }, () => {
  test("loads workspace knowledge base list without errors", async ({
    app,
    browser,
    screen,
  }) => {
    await app.open("/");
    await expect(browser).toHaveURL(/\/projects\/[^/]+\/kbs/);
    await expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "新建知识库" }),
    ).toBeVisible();
    const provisionCallout = screen.getByRole("region", {
      name: "外围自动同步接入",
    });
    await expect(provisionCallout).toBeVisible();
    await expect(
      provisionCallout.getByRole("heading", { name: "外围自动同步接入" }),
    ).toBeVisible();
    await expect(
      provisionCallout.getByText(
        "okfkb sync provision github --repo-url <repo> --wait",
      ),
    ).toBeVisible();
    await expect(screen.getByText("无法连接认证服务")).toBeHidden();
    await expect(screen.getByText("知识库列表加载失败")).toBeHidden();
  });

  test("creates a manual-docs knowledge base and shows it in the workspace list", async ({
    app,
    browser,
    screen,
  }) => {
    const kbName = `Web E2E 手写文档库 ${Date.now()}`;

    await app.open("/");
    await screen.getByRole("button", { name: "新建知识库" }).click();

    const dialog = screen.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("知识库名称").fill(kbName);
    const manualDocs = dialog.getByRole("radio", { name: /手写文档/ });
    await manualDocs.click();
    await expect(manualDocs).toBeChecked();
    await dialog.getByRole("button", { name: "立即创建" }).click();

    await expect(browser).toHaveURL(/\/projects\/[^/]+\/kbs\/[^/]+\/wiki/);
    await expect(
      screen.getByRole("button", { name: "切换当前知识库" }),
    ).toContainText(kbName);

    await screen.getByRole("button", { name: "返回工作区知识库列表" }).click();
    await expect(browser).toHaveURL(/\/projects\/[^/]+\/kbs$/);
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

    const kbName = `Web E2E LiveX 业务图谱库 ${Date.now()}`;

    await app.open("/");
    await screen.getByRole("button", { name: "新建知识库" }).click();

    const createDialog = screen.getByRole("dialog");
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("知识库名称").fill(kbName);
    const manualDocs = createDialog.getByRole("radio", { name: /手写文档/ });
    await manualDocs.click();
    await createDialog.getByRole("button", { name: "立即创建" }).click();

    await expect(browser).toHaveURL(/\/projects\/[^/]+\/kbs\/[^/]+\/wiki/);
    const currentUrl = await browser.url();
    const match = /\/projects\/([^/]+)\/kbs\/([^/]+)\/wiki/u.exec(currentUrl);
    expect(match).not.toBeNull();
    const wsId = match![1]!;
    const kbId = match![2]!;

    const seeded = await browser.evaluate(
      async ({ targetKbId }) => {
        const post = async (url: string, body: Record<string, unknown>) => {
          const res = await fetch(url, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            throw new Error(
              `POST ${url} failed: ${res.status} ${await res.text()}`,
            );
          }
          return (await res.json()) as Record<string, unknown>;
        };
        const put = async (url: string, body: Record<string, unknown>) => {
          const res = await fetch(url, {
            method: "PUT",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            throw new Error(
              `PUT ${url} failed: ${res.status} ${await res.text()}`,
            );
          }
          return (await res.json()) as Record<string, unknown>;
        };

        await put(`/api/v1/kbs/${targetKbId}/pages/content`, {
          path: "docs/refund-rule.md",
          markdown:
            "---\ntype: Guide\ntitle: 退款回调规则\nstatus: stable\n---\n\n# 退款回调规则\n\n## 规则\n\n退款回调必须验签后入账。\n",
        });
        await post(`/api/v1/kbs/${targetKbId}/pages/verify`, {
          page: "docs/refund-rule.md",
        });

        const domainRes = await post(`/api/v1/kbs/${targetKbId}/domains`, {
          title: "支付退款",
          owner: "支付交易组",
          body: "## 业务边界\n\n负责渠道退款回调处理。",
        });
        const domainPath = String(
          (domainRes.page as Record<string, unknown>).path,
        );
        await post(`/api/v1/kbs/${targetKbId}/pages/verify`, {
          page: domainPath,
          publish: true,
        });

        const scenarioRes = await post(`/api/v1/kbs/${targetKbId}/scenarios`, {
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
              steps: [
                { action: "核对退款回调规则", page: "docs/refund-rule.md" },
              ],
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
        const scenarioPath = String(
          (scenarioRes.page as Record<string, unknown>).path,
        );
        await post(`/api/v1/kbs/${targetKbId}/pages/verify`, {
          page: scenarioPath,
          publish: true,
        });
        return { domainPath, scenarioPath };
      },
      { targetKbId: kbId },
    );
    expect(seeded.scenarioPath).toContain("渠道退款回调");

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

    const newBenchmarkTab = screen.getByRole("tab", { name: "新建基准对照" });
    await expect(newBenchmarkTab).toBeVisible();
    await newBenchmarkTab.click();
    await expect(screen.getByLabel("数据集版本")).toBeVisible();
    await expect(screen.getByLabel("被测系统版本")).toBeVisible();
    await expect(screen.getByLabel("测评器版本")).toBeVisible();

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

    await app.open(
      `/projects/${wsId}/kbs/${kbId}/graph?mode=business&target=${encodeURIComponent(seeded.scenarioPath)}&impactDepth=4`,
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

    const seededLedger = await browser.evaluate(
      async ({ targetKbId, scenarioPath }) => {
        const post = async (url: string, body: Record<string, unknown>) => {
          const res = await fetch(url, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            throw new Error(
              `POST ${url} failed: ${res.status} ${await res.text()}`,
            );
          }
          return (await res.json()) as Record<string, unknown>;
        };
        const created = await post(`/api/v1/kbs/${targetKbId}/ledgers`, {
          taskKey: "refund-callback-verify-e2e",
          scenarioPath,
          environment: "prod-east",
        });
        const ledgerId = String(created.id);
        await post(`/api/v1/kbs/${targetKbId}/ledgers/${ledgerId}/events`, {
          op: "mark_visited",
          targetKind: "resource",
          target: "docs/refund-rule.md#L1-L20",
        });
        await post(`/api/v1/kbs/${targetKbId}/ledgers/${ledgerId}/events`, {
          op: "mark_visited",
          targetKind: "resource",
          target: "repo://refund-service/src/callback.ts#L10-L30",
        });
        await post(`/api/v1/kbs/${targetKbId}/ledgers/${ledgerId}/events`, {
          op: "confirm_fact",
          statement: "退款回调必须完成验签并执行幂等锁校验",
          chainId: "callback-sync",
          resource: "docs/refund-rule.md",
          environment: "prod-east",
        });
        const gapRes = await post(
          `/api/v1/kbs/${targetKbId}/ledgers/${ledgerId}/events`,
          {
            op: "report_gap",
            question: "缺少退款回调超时重入的兜底重试策略说明",
            scope: "异步重试死信队列处理",
          },
        );
        const gapRequestId = String(gapRes.createdRequestId ?? "");
        await post(`/api/v1/kbs/${targetKbId}/ledgers/${ledgerId}/events`, {
          op: "record_contradiction",
          claimA: "同步回调在 prod-east 启用 25% 灰度",
          claimB: "线上配置中心显示 prod-east 灰度比例为 100%",
          resourceA: "docs/refund-rule.md",
          resourceB: "repo://refund-service/config/gray.json",
        });
        return { ledgerId, gapRequestId };
      },
      { targetKbId: kbId, scenarioPath: seeded.scenarioPath },
    );
    expect(seededLedger.ledgerId).toBeTruthy();
    expect(seededLedger.gapRequestId).toBeTruthy();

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
    const escapedLedgerId = seededLedger.ledgerId.replace(
      /[.*+?^${}()|[\]\\]/gu,
      "\\$&",
    );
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

    const gapReqButton = screen.getByRole("button", {
      name: seededLedger.gapRequestId,
    });
    await expect(gapReqButton).toBeVisible();
    await gapReqButton.click();
    const escapedGapReqId = seededLedger.gapRequestId.replace(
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

    await app.open(`/projects/${wsId}/kbs/${kbId}/scenarios`);
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
    const editSceneBtn = screen.getByRole("button", { name: "编辑场景" });
    await expect(editSceneBtn).toBeVisible();
    await editSceneBtn.click();

    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/scenarios\\?(?:[^#]*&)?page=[^&]+&edit=1(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "编辑业务场景" }),
    ).toBeVisible();
    await expect(screen.getByRole("dialog")).toBeHidden();
    await expect(
      screen.getByRole("button", { name: /证据预览/ }),
    ).toBeVisible();

    await browser.reload();
    await expect(browser).toHaveURL(
      new RegExp(
        `/projects/${wsId}/kbs/${kbId}/scenarios\\?(?:[^#]*&)?page=[^&]+&edit=1(?:&|$)`,
      ),
    );
    await expect(
      screen.getByRole("heading", { name: "编辑业务场景" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("button", { name: /证据预览/ }),
    ).toBeVisible();

    const editorWebMcp = await browser.evaluate(async () => {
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
    expect(editorWebMcp.toolNames).toEqual(["act", "query", "snapshot"]);
    expect(
      editorWebMcp.confirmAttrs.some((text) => text.includes("渠道退款回调")),
    ).toBe(true);
    expect(
      editorWebMcp.snapshotConfirms.some((text) =>
        text.includes("渠道退款回调"),
      ),
    ).toBe(true);

    const backToScenariosBtn = screen.getByRole("button", {
      name: "返回业务场景",
    });
    await expect(backToScenariosBtn).toBeVisible();
    await backToScenariosBtn.click();
    await expect(browser).toHaveURL(
      new RegExp(`/projects/${wsId}/kbs/${kbId}/scenarios(?:\\?(?!.*edit=)|$)`),
    );
    await expect(
      screen.getByRole("heading", { name: "渠道退款回调" }),
    ).toBeVisible();
  });
});
