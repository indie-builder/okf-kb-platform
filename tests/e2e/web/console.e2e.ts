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

  test("switches to Business Knowledge Graph and opens Scenarios Audit and Eval/Benchmark dialogs", async ({
    app,
    browser,
    screen,
  }) => {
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

    const auditBtn = screen.getByRole("button", { name: "全量自查" });
    await expect(auditBtn).toBeVisible();
    await auditBtn.click();

    const auditDialog = screen.getByRole("dialog");
    await expect(auditDialog).toBeVisible();
    await expect(auditDialog.getByText("全量自查与漂移审计")).toBeVisible();
    await auditDialog.getByRole("button", { name: "执行全量自查" }).click();
    await expect(
      auditDialog.getByText(
        "本次扫描未发现未登记消费方、配置开关漂移或仓库基线落后问题。",
      ),
    ).toBeVisible();
    await auditDialog.getByRole("button", { name: "关闭全量自查" }).click();
    await expect(auditDialog).toBeHidden();

    const evalBtn = screen.getByRole("button", { name: "任务评测" });
    await expect(evalBtn).toBeVisible();
    await evalBtn.click();

    const evalDialog = screen.getByRole("dialog");
    await expect(evalDialog).toBeVisible();
    await expect(evalDialog.getByText("业务任务评测")).toBeVisible();
    await evalDialog.getByRole("button", { name: /交付基准对照/ }).click();
    await expect(evalDialog.getByLabel("数据集版本")).toBeVisible();
    await expect(evalDialog.getByLabel("被测系统版本")).toBeVisible();
    await expect(evalDialog.getByLabel("测评器版本")).toBeVisible();
    await evalDialog.getByRole("button", { name: "关闭任务评测" }).click();
    await expect(evalDialog).toBeHidden();
  });
});
