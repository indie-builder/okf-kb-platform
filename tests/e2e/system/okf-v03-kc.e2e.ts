import { afterAll, beforeAll, describe, expect, test } from "e2e";
import { validateOkfFrontmatter } from "../../../packages/okf-core/dist/index.js";
import type { ServerRuntime } from "../../../apps/server/src/app.js";
import {
  type ApiClient,
  asArray,
  asRecord,
  createClient,
  cleanEnv,
  runCliAsync,
  mdDoc,
  recs,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-okf-v03-kc-strong-secret-0123456789abcdef";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const mkKb = (c: ApiClient, name: string, mode = "docs", language = "en") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { commitMessage: `Seed ${p}` });
const pageMd = async (c: ApiClient, id: string, p: string) =>
  String(asRecord((await c.getPage(id, p)).page).markdown);

describe(
  "OKF v0.3 Knowledge Compiler E2E (HTTP + MCP)",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let runtime!: ServerRuntime;
    let baseUrl = "";
    let owner!: ApiClient;
    let api!: ApiClient;

    beforeAll(async () => {
      const b = await harness.boot("okfkb-v03-kc-e2e-", {
        API_KEY_SECRET: PROD_SECRET,
      });
      runtime = b.runtime;
      baseUrl = b.baseUrl;
      owner = (
        await b.setupOwner(
          "kc-owner@okf-v03.test",
          "KC Owner",
          "KcOwnerPassword123!",
          "OKF v0.3 KC Workspace",
          "10.0.1.1",
        )
      ).client;
      const key = await owner.createKey({
        name: "KC Full Editor Key",
        role: "admin",
        scopes: ["kb:read", "kb:write", "kb:admin"],
      });
      api = createClient(baseUrl, { token: key.secretKey });
    });

    afterAll(() => harness.cleanup());

    test(
      "scenario review follows the actual document versions, not the last approval",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(owner, "Returns operations", "hybrid", "zh");
        const route = kb(id, "/scenarios");
        const rule = "policy/returns.md",
          code = "code/scan.md";
        await seed(
          owner,
          id,
          rule,
          "---\ntype: Guide\ntitle: 仓库签收\nstatus: stable\n---\n\n## 起算时间\n\n仓库签收后开始计时。",
        );
        const source =
          "---\ntype: Reference\ntitle: 扫描服务\nstatus: stable\nsources:\n  - resource: repo://warehouse/src/scan.ts\n---\n\n## 入口\n\nscanParcel starts the clock.";
        await seed(owner, id, code, source);
        const domain = String(
          asRecord(
            (
              await owner.post(kb(id, "/domains"), {
                title: "逆向履约",
                owner: "售后组",
                body: "## 边界\n\n从门店交接到仓库验收。",
              })
            ).page,
          ).path,
        );
        expect(domain).toBe("wiki/entities/逆向履约.md");
        await owner.post(kb(id, "/pages/verify"), {
          page: domain,
          publish: true,
        });
        const spec = {
          title: "跨店退货",
          domain,
          owner: "售后组",
          aliases: ["异店退件"],
          body: "## 业务规则\n\n门店代收不触发验收。",
          steps: [
            { action: "核对签收条款", page: rule },
            { action: "核对扫码入口", page: code, symbol: "scanParcel" },
          ],
        };
        const list = async () => recs((await owner.get(route)).items);
        expect(await list()).toHaveLength(0);
        const scoped = await owner.createKey({
          name: "Scenario reader",
          role: "viewer",
          scopes: ["kb:read"],
          allowedKbIds: [id],
        });
        const reader = createClient(baseUrl, { token: scoped.secretKey });
        await reader.post(route, spec, 403);
        await owner.post(
          route,
          { ...spec, steps: [{ action: "missing", page: "no.md" }] },
          400,
        );
        const draft = asRecord((await owner.post(route, spec)).page);
        const scene = String(draft.path);
        expect(scene).toBe("wiki/synthesis/逆向履约/跨店退货.md");
        expect(draft.status).toBe("draft");
        await owner.post(route, spec, 409);
        const check = async (publish = false) =>
          owner.post(kb(id, "/pages/verify"), { page: scene, publish });
        await check(true);
        const current = (await list())[0]!;
        expect(current.state).toBe("ready");
        expect(recs(current.steps).map((step) => step.state)).toEqual([
          "current",
          "current",
        ]);
        const saved = await pageMd(owner, id, scene);
        expect(validateOkfFrontmatter(saved).valid).toBe(true);
        expect(saved).toContain("x-okfkb-scenario:");
        expect(saved).toContain("[核对扫码入口](../../../code/scan.md)");
        expect(recs((await owner.get(route)).domains)[0]).toMatchObject({
          path: domain,
          owner: "售后组",
          state: "current",
        });
        expect(
          recs((await owner.get(kb(id, "/graph"))).edges).filter(
            (e) => e.source === scene.slice(0, -3),
          ),
        ).toHaveLength(3);

        const discover = {
          kbId: id,
          scenariosOnly: true,
          query: "调整异店退件的验收时间",
        };
        const entry = await reader.mcpTool(
          "kb_context",
          discover,
          "?profile=read",
        );
        expect(recs(entry.scenarios).map((s) => s.path)).toEqual([scene]);
        expect(entry.citations).toEqual([]);
        expect(entry.packedMarkdown).not.toContain("scanParcel");
        const select = { kbId: id, scenario: scene, trust: "current" };
        const pack = await reader.mcpTool(
          "kb_context",
          select,
          "?profile=agent",
        );
        expect(recs(pack.matchedPages).map((p) => p.page)).toEqual([
          scene,
          domain,
          rule,
          code,
        ]);
        expect(asRecord(pack.budget).truncated).toBe(false);
        expect(pack.packedMarkdown).toContain("从门店交接到仓库验收。");
        expect(pack.packedMarkdown).toContain("核对扫码入口");
        expect(recs(pack.citations).some((c) => c.page === code)).toBe(true);
        expect(recs(pack.citations).some((c) => c.page === domain)).toBe(true);
        const noMatch = await reader.post("/api/v1/context/pack", {
          ...discover,
          query: "quasar-no-match",
        });
        expect(noMatch.scenarios).toEqual([]);
        for (const [query, expected] of [
          ["顾客在其他门店退货，什么时候签收？", [scene]],
          ["请核对 scanParcel 的实现", [scene]],
          ["员工试用期内退货报销流程", []],
        ] as const) {
          const result = await reader.mcpTool(
            "kb_context",
            { ...discover, query },
            "?profile=read",
          );
          expect(recs(result.scenarios).map((r) => r.path)).toEqual(expected);
        }
        const checkFile = await reader.post("/api/v1/context/pack", {
          kbId: id,
          activeFiles: ["src/scan.ts"],
        });
        expect(recs(checkFile.scenarios)[0]?.owner).toBe("售后组");
        const delta = await api.mcpTool("kb_check_diff", {
          kbId: id,
          changedFiles: [{ path: "src/scan.ts" }],
          includePrompt: true,
        });
        expect(recs(delta.affectedScenarios)[0]).toMatchObject({
          path: scene,
          affectedPages: [code],
          owner: "售后组",
        });
        expect(delta.repairPrompt).toContain(scene);
        const dir = harness.tmpDir("okfkb-scenes-");
        const invoke = async (args: string[]) => {
          const exe = await runCliAsync(
            ["context", ...args, "--json"],
            dir,
            cleanEnv({
              OKFKB_CONFIG_DIR: dir,
              OKFKB_SERVER_URL: baseUrl,
              OKFKB_API_KEY: scoped.secretKey,
            }),
          );
          expect(exe.stderr).toBe("");
          expect(exe.exitCode).toBe(0);
          return asRecord(JSON.parse(exe.stdout));
        };
        expect(
          recs(
            (await invoke(["--scenarios", "--kb", id, discover.query]))
              .scenarios,
          )[0]?.path,
        ).toBe(scene);
        const offline = harness.tmpDir("okfkb-scenes-local-");
        for (const p of [domain, rule, code, scene])
          await Bun.write(offline + "/" + p, await pageMd(owner, id, p));
        const local = await invoke([
          "--local",
          offline,
          "--scenario",
          scene,
          "--trust",
          "current",
        ]);
        expect(recs(local.matchedPages).map((p) => p.page)).toEqual([
          scene,
          domain,
          rule,
          code,
        ]);
        expect(asRecord(local.budget).truncated).toBe(false);
        expect(local.packedMarkdown).toContain("从门店交接到仓库验收。");
        expect(local.packedMarkdown).toContain("核对扫码入口");

        const sample = dir + "/tasks.json";
        await Bun.write(
          sample,
          JSON.stringify([
            { query: "异店退件", expected: [scene] },
            {
              query: "三方物流转运",
              expected: ["wiki/synthesis/逆向履约/转运.md"],
            },
            { query: "ZX149", expected: [scene] },
            { query: "星际航运", expected: [] },
            {
              query: "验收扫描",
              activeFiles: ["src/scan.ts"],
              expected: [scene],
            },
          ]),
        );
        const assessment = await runCliAsync(
          ["eval-scenarios", sample, "--kb", id, "--json", "--fail-on-miss"],
          dir,
          cleanEnv({
            OKFKB_CONFIG_DIR: dir,
            OKFKB_SERVER_URL: baseUrl,
            OKFKB_API_KEY: scoped.secretKey,
          }),
        );
        expect(assessment.exitCode).toBe(2);
        const scored = asRecord(JSON.parse(assessment.stdout));
        expect(recs(scored.cases).map((c) => c.outcome)).toEqual([
          "pass",
          "uncovered",
          "miss",
          "pass",
          "pass",
        ]);
        expect(scored).toMatchObject({
          total: 5,
          coverage: 0.75,
          precision: 1,
          recall: 2 / 3,
          f1: 0.8,
        });
        const runInput = {
          name: "退件用户任务",
          save: true,
          cases: [
            {
              query: "异店退件",
              expected: [scene],
              requiredPages: [rule, code],
              requiredFacts: ["仓库签收后开始计时"],
              observation: {
                correct: true,
                baseline: false,
                assisted: true,
                reference: "验收记录 A17",
              },
            },
            {
              query: "跨店退货",
              expected: [scene],
              requiredFacts: ["门店接收即倒计时"],
              observation: {
                correct: false,
                baseline: true,
                assisted: true,
                reference: "验收记录 A18",
              },
            },
            { query: "无关查询", expected: [] },
          ],
        };
        const savedRun = await owner.post(route + "/evaluate", runInput);
        expect(savedRun.scores).toMatchObject({
          total: 3,
          passed: 2,
          coverage: 1,
          readyCoverage: 1,
          precision: 1,
          recall: 1,
          factCoverage: 0.5,
          answerAccuracy: 0.5,
          paired: 2,
          successDelta: 0.5,
        });
        expect(recs(savedRun.cases)[1]).toMatchObject({
          outcome: "evidence",
          missingFacts: ["门店接收即倒计时"],
        });
        expect(
          (await owner.get(route + "/evaluations/" + savedRun.id)).cases,
        ).toEqual(savedRun.cases);
        expect(
          recs((await owner.get(route + "/evaluations")).items)[0]?.id,
        ).toBe(savedRun.id);
        const scope = "?kbId=" + id;
        const detail = await api.mcpTool(
          "kb_scenario_runs",
          { runId: savedRun.id },
          scope,
        );
        expect(detail.cases).toEqual(savedRun.cases);
        const repeat = await api.mcpTool(
          "kb_evaluate_scenarios",
          { replay: savedRun.id },
          scope,
        );
        expect(repeat.scores).toMatchObject({
          paired: 0,
          assessed: 0,
          answerAccuracy: null,
          successDelta: null,
        });
        await reader.post(route + "/evaluate", runInput, 403);
        await reader.get(route + "/evaluations", 403);
        const separate = await mkKb(owner, "独立库");
        await owner.get(
          kb(separate, "/scenarios/evaluations/" + savedRun.id),
          404,
        );
        const edit = {
          ...spec,
          path: scene,
          expectedVersionHash: current.versionHash,
          owner: "服务体验组",
        };
        await owner.post(
          route,
          { ...edit, expectedVersionHash: draft.versionHash },
          409,
        );
        const candidate = asRecord((await owner.post(route, edit)).proposal);
        expect(candidate.status).toBe("open");
        expect((await list())[0]?.proposalId).toBe(candidate.id);
        await owner.post(kb(id, "/pages/verify"), { page: scene }, 409);
        expect(asRecord((await owner.post(route, edit)).proposal).id).toBe(
          candidate.id,
        );
        expect((await list())[0]?.owner).toBe(spec.owner);
        await owner.post(kb(id, "/proposals/" + candidate.id + "/approve"), {});
        expect((await list())[0]).toMatchObject({
          owner: edit.owner,
          state: "review",
        });
        await check();
        await seed(
          owner,
          id,
          code,
          source.replace("scanParcel", "confirmArrival"),
        );
        const changed = (await list())[0]!;
        expect(changed.state).toBe("review");
        const comparison = asRecord(
          (
            await reader.get(
              kb(id, `/pages/diff?path=${code}&from=${changed.baseline}`),
            )
          ).diff,
        );
        expect(comparison.beforeContent).toContain("scanParcel");
        expect(comparison.afterContent).toContain("confirmArrival");
        const sceneDiff = asRecord(
          (
            await reader.get(
              kb(
                id,
                `/pages/diff?path=${encodeURIComponent(scene)}&from=${changed.baseline}`,
              ),
            )
          ).diff,
        );
        expect(sceneDiff.unifiedDiff).toContain("b/" + scene);
        const counts = async () =>
          asRecord(
            recs(
              (await owner.get("/api/v1/workspaces/ws-default/overview")).kbs,
            ).find((k) => k.id === id)?.stats,
          );
        expect((await counts()).scenarioReviewCount).toBe(1);
        expect(recs(changed.steps)[1]?.state).toBe("changed");
        const stale = await reader.mcpTool("kb_context", select);
        expect(stale.matchedPages).toEqual([]);
        expect(stale.packedMarkdown).not.toContain("confirmArrival");
        expect(
          recs(
            (
              await reader.post("/api/v1/search", {
                kbId: id,
                query: "跨店退货",
                trust: "reviewed",
              })
            ).results,
          ).some((h) => h.page === scene),
        ).toBe(false);
        const all = await reader.mcpTool("kb_context", {
          ...select,
          trust: "all",
        });
        expect(asRecord(all.scenario).state).toBe("review");
        expect(all.warnings).toContain(expect.stringContaining(code));
        await check();
        expect((await list())[0]?.state).toBe("ready");
        expect((await counts()).scenarioReviewCount).toBe(0);
        const moved = "code/receipt.md";
        await owner.post(kb(id, "/pages/move"), {
          fromPath: code,
          toPath: moved,
        });
        expect(recs((await list())[0]!.steps)[1]).toMatchObject({
          page: moved,
          state: "current",
        });
        await owner.del(
          kb(id, "/pages/content?path=" + encodeURIComponent(moved)),
        );
        expect(recs((await list())[0]!.steps)[1]?.state).toBe("missing");
        await owner.post(kb(id, "/pages/verify"), { page: scene }, 400);
        expect((await list())[0]?.state).toBe("review");
      },
    );

    test(
      "scenario context pack preserves pre-heading intro and owning domain boundary across MCP, HTTP, and offline CLI with honest truncation",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(
          owner,
          "Scenario preamble boundary",
          "hybrid",
          "zh",
        );
        const step = "policy/check-seal.md";
        await seed(
          owner,
          id,
          step,
          "---\ntype: Guide\ntitle: 封签核验\nstatus: stable\n---\n\n## 核验动作\n\n核对运单条码与外箱完整度。",
        );
        const introRule =
          "SCENARIO_PREAMBLE_ONLY_RULE_9481：跨仓退件必须由值班经理复核电子封签后才可入库。";
        const domainIntroRule =
          "DOMAIN_BOUNDARY_ONLY_RULE_9482：本业务域仅覆盖直营仓逆向履约，加盟网点暂不纳入自动赔付。";
        const domainH2Rule =
          "DOMAIN_BOUNDARY_H2_RULE_9483：超期超过七日的退单自动转人工仲裁。";
        const pad = (tag: string) =>
          Array.from(
            { length: 8 },
            (_, i) =>
              `${tag} 第${i + 1}条细则：执行前必须核验交接单号、时间戳、责任人签名与异常处理回执。`,
          ).join("\n");
        const domain = String(
          asRecord(
            (
              await owner.post(kb(id, "/domains"), {
                title: "直营逆向边界",
                owner: "履约治理组",
                body: `${domainIntroRule}\n\n${pad("域边界说明")}\n\n## 边界约束\n\n${domainH2Rule}`,
              })
            ).page,
          ).path,
        );
        await owner.post(kb(id, "/pages/verify"), {
          page: domain,
          publish: true,
        });
        const scene = String(
          asRecord(
            (
              await owner.post(kb(id, "/scenarios"), {
                title: "跨仓封签复核",
                domain,
                owner: "履约治理组",
                body: `${introRule}\n\n${pad("场景前言约束")}\n\n## 补充说明\n\n异常破损件需拍照归档。`,
                steps: [{ action: "核对封签动作", page: step }],
              })
            ).page,
          ).path,
        );
        await owner.post(kb(id, "/pages/verify"), {
          page: scene,
          publish: true,
        });

        const savedScene = await pageMd(owner, id, scene);
        const savedStep = await pageMd(owner, id, step);
        expect(savedScene.indexOf(introRule)).toBeGreaterThan(-1);
        expect(savedScene.indexOf("## ")).toBeGreaterThan(
          savedScene.indexOf(introRule),
        );
        expect(savedStep).not.toContain(introRule);
        expect(savedStep).not.toContain(domainIntroRule);
        expect(savedStep).not.toContain(domainH2Rule);

        const req = { kbId: id, scenario: scene, trust: "current" };
        const assertFullPack = (res: Record<string, unknown>) => {
          const budget = asRecord(res.budget);
          const md = String(res.packedMarkdown);
          const matched = recs(res.matchedPages);
          const cits = recs(res.citations);
          expect(budget.truncated).toBe(false);
          expect(matched.map((p) => p.page)).toEqual([scene, domain, step]);
          for (const m of matched)
            expect(asArray(m.sections).length).toBeGreaterThan(0);
          expect(md).toContain(introRule);
          expect(md).toContain(domainIntroRule);
          expect(md).toContain(domainH2Rule);
          expect(md).toContain("核对运单条码与外箱完整度");
          expect(cits.some((c) => c.page === scene)).toBe(true);
          expect(cits.some((c) => c.page === domain)).toBe(true);
        };

        const mcpFull = await api.mcpTool("kb_context", req, "?profile=agent");
        assertFullPack(mcpFull);

        const httpFull = await api.post("/api/v1/context/pack", req);
        assertFullPack(httpFull);

        const dir = harness.tmpDir("okfkb-preamble-cli-");
        const offline = harness.tmpDir("okfkb-preamble-local-");
        for (const p of [domain, step, scene])
          await Bun.write(offline + "/" + p, await pageMd(owner, id, p));
        const runLocal = async (extra: string[] = []) => {
          const exe = await runCliAsync(
            [
              "context",
              "--local",
              offline,
              "--scenario",
              scene,
              "--trust",
              "current",
              ...extra,
              "--json",
            ],
            dir,
            cleanEnv({ OKFKB_CONFIG_DIR: dir }),
          );
          expect(exe.stderr).toBe("");
          expect(exe.exitCode).toBe(0);
          return asRecord(JSON.parse(exe.stdout));
        };

        const cliFull = await runLocal();
        assertFullPack(cliFull);

        const assertTightPack = (
          res: Record<string, unknown>,
          maxTokens: number,
        ) => {
          const budget = asRecord(res.budget);
          const md = String(res.packedMarkdown);
          expect(budget.truncated).toBe(true);
          expect(Number(budget.usedTokens)).toBeLessThanOrEqual(maxTokens);
          expect(md).not.toContain(domainH2Rule);
        };

        assertTightPack(
          await api.mcpTool(
            "kb_context",
            { ...req, maxTokens: 200 },
            "?profile=agent",
          ),
          200,
        );
        assertTightPack(
          await api.post("/api/v1/context/pack", { ...req, maxTokens: 200 }),
          200,
        );
        const fullTokens = Number(asRecord(httpFull.budget).usedTokens);
        const midBudget = Math.max(200, Math.floor(fullTokens * 0.6));
        assertTightPack(
          await api.post("/api/v1/context/pack", {
            ...req,
            maxTokens: midBudget,
          }),
          midBudget,
        );
        assertTightPack(await runLocal(["--max-tokens", "200"]), 200);
      },
    );

    test(
      "scenario freshness follows raw source snapshots and the actual page versions across approvals",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(owner, "Warehouse drift", "hybrid", "zh");
        const post = (p: string, data: Record<string, unknown>, status = 200) =>
          owner.post(kb(id, p), data, status);
        const domain = String(
          asRecord(
            (
              await post("/domains", {
                title: "售后",
                body: "门店到仓售后",
                owner: "运营组",
              })
            ).page,
          ).path,
        );
        const raw = "raw/times.md",
          rule = "wiki/concepts/times.md";
        const update = (hours: number) =>
          post("/import/okf", {
            files: [
              {
                path: raw,
                content: `# Operations\n\n验收期限为 ${hours} 小时。`,
              },
            ],
            mode: "merge",
          });
        await update(24);
        await seed(
          owner,
          id,
          rule,
          "---\ntype: concept\ntitle: 验收时限\nstatus: stable\nsources:\n  - resource: /raw/times.md\n---\n\n## 计时\n\n以仓库扫码入库为准。",
        );
        const payload = {
          domain,
          title: "异地验收",
          body: "## 验收\n\n遵守到仓验收时限。",
          owner: "运营组",
          steps: [{ action: "查时限", page: rule, kind: "rule" }],
        };
        const draft = asRecord(
          (
            await post("/scenarios", {
              ...payload,
              questions: ["适用于跨境订单吗？"],
            })
          ).page,
        );
        const page = String(draft.path);
        const check = () => post("/pages/verify", { page, publish: true }, 400);
        await check();
        await post("/scenarios", {
          ...payload,
          path: page,
          expectedVersionHash: draft.versionHash,
        });
        await check();
        await post("/pages/verify", { page: domain, publish: true });
        await post("/pages/verify", { page: rule });
        await post(
          "/pages/verify",
          { page, publish: true, expectedDependencies: {} },
          409,
        );
        await post("/pages/verify", { page, publish: true });
        const inspect = async () =>
          recs((await api.get(kb(id, "/scenarios"))).items)[0]!;
        const visible = async () =>
          recs(
            (
              await api.mcpTool("kb_search", {
                query: payload.title,
                kbId: id,
                trust: "reviewed",
              })
            ).results,
          ).some((p) => p.page === page);
        const initial = await inspect();
        expect(initial.state).toBe("ready");
        expect(recs(initial.evidence)[0]).toMatchObject({
          state: "current",
          resource: "/raw/times.md",
        });
        expect(await visible()).toBe(true);
        const scopedQuery = "?profile=read&kbId=" + id;
        const inspected = asRecord(
          (
            await api.mcpTool(
              "kb_list_scenarios",
              { scenario: page },
              scopedQuery,
            )
          ).scenario,
        );
        expect(inspected.domainPath).toBe(domain);
        const evidence = await api.mcpTool(
          "kb_read_evidence",
          { scenario: page, resource: "/raw/times.md" },
          scopedQuery,
        );
        expect(evidence.untrusted).toBe(true);
        expect(evidence.text).toContain("# Operations\n\n验收期限为 24 小时。");
        expect(evidence.text).toContain("<untrusted-snippet");
        const focused = await api.mcpTool(
          "kb_read_evidence",
          {
            scenario: page,
            resource: "/raw/times.md",
            startLine: 2,
            endLine: 3,
          },
          scopedQuery,
        );
        expect(focused).toMatchObject({
          startLine: 2,
          endLine: 3,
          totalLines: 3,
        });
        expect(focused.text).toContain(">\n验收期限为 24 小时。<");
        expect(focused.text).not.toContain("Operations");
        const outside = await api.mcp(
          "tools/call",
          {
            name: "kb_read_evidence",
            arguments: { scenario: page, resource: "/raw/elsewhere.md" },
          },
          scopedQuery,
        );
        expect(asRecord(outside.json?.result).isError).toBe(true);
        await update(48);
        const stale = await inspect();
        expect(stale.state).toBe("review");
        expect(asRecord((await owner.getPage(id, page)).page)).toMatchObject({
          isStale: true,
          trustTier: "unverified",
        });
        const visibleHits = recs(
          (await api.mcpTool("kb_search", { kbId: id, query: payload.title }))
            .results,
        ).filter((h) => h.page === page);
        expect(visibleHits[0]).toMatchObject({
          isStale: true,
          trustTier: "unverified",
        });
        const staleBatch = await api.mcpTool("kb_read_batch", {
          items: [{ kbId: id, page }],
        });
        expect(recs(staleBatch.items)[0]?.trustStatus).toBe("stale");
        expect(recs(stale.evidence)[0]?.state).toBe("changed");
        expect(await visible()).toBe(false);
        await post("/pages/verify", { page });
        expect(await pageMd(owner, id, page)).toContain(
          String(recs(stale.evidence)[0]?.currentVersion).slice(0, 12),
        );
        expect((await inspect()).state).toBe("ready");
        await seed(
          owner,
          id,
          rule,
          (await pageMd(owner, id, rule)).replace("扫码入库", "人工入库"),
        );
        expect((await inspect()).state).toBe("review");
        expect(await visible()).toBe(false);
        await post("/pages/verify", { page: rule });
        expect(await visible()).toBe(false);
        await post("/pages/verify", { page });
        expect(await visible()).toBe(true);
      },
    );

    test(
      "scenario impact distinguishes GitLab and GitHub repositories with the same relative source path",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(owner, "App boundaries", "hybrid", "zh");
        const domain = String(
          asRecord(
            (
              await owner.post(kb(id, "/domains"), {
                title: "售后",
                owner: "产品组",
                body: "售后服务范围",
              })
            ).page,
          ).path,
        );
        const projects = [
          "gitlab://git.example.test/store/returns",
          "github://warehouse/core",
        ];
        const scenes = [];
        for (const [i, project] of projects.entries()) {
          const page = `wiki/sources/step-${i}.md`;
          await seed(
            owner,
            id,
            page,
            `---\ntype: source-summary\ntitle: "入口 ${i}"\nstatus: stable\nsources:\n  - resource: "${project}@main/src/签收.ts#L2-L4"\n---\n\n## 接口\n\nresolveInboundEvent`,
          );
          const r = await owner.post(kb(id, "/scenarios"), {
            domain,
            title: ["门店代收", "签收扫描"][i],
            owner: "运营组",
            body: "## 入口\n\n各自的接收入口。",
            steps: [{ action: "核对入口", page }],
          });
          scenes.push(String(asRecord(r.page).path));
        }
        const [repository] = projects;
        const change = { kbId: id, changedFiles: [{ path: "src/签收.ts" }] };
        expect(
          recs((await api.mcpTool("kb_check_diff", change)).affectedScenarios),
        ).toHaveLength(2);
        const res = await api.mcpTool("kb_check_diff", {
          ...change,
          repository,
        });
        expect(recs(res.affectedScenarios).map((p) => p.path)).toEqual([
          scenes[0],
        ]);
        const quoted = String.raw`src/\347\255\276\346\224\266.ts`;
        const patch = `diff --git "a/${quoted}" "b/${quoted}"\n--- "a/${quoted}"\n+++ "b/${quoted}"\n@@ -2,1 +2,1 @@\n-before\n+after`;
        const pasted = await api.mcpTool("kb_check_diff", {
          kbId: id,
          repository,
          gitDiff: patch,
        });
        expect(recs(pasted.affectedScenarios).map((p) => p.path)).toEqual([
          scenes[0],
        ]);
        const matched = await api.mcpTool("kb_context", {
          kbId: id,
          repository: projects[1] + "@main",
          activeFiles: ["src/签收.ts"],
          scenariosOnly: true,
        });
        expect(recs(matched.scenarios).map((p) => p.path)).toEqual([scenes[1]]);
      },
    );

    test(
      "scenario compilation connects an SOP to its producer, consumer and flags, then proposes a bounded revision",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(owner, "Scenario synthesis", "hybrid", "zh");
        const post = (p: string, data: Record<string, unknown>, code = 200) =>
          owner.post(kb(id, p), data, code);
        const domain = String(
          asRecord(
            (
              await post("/domains", {
                title: "仓库作业",
                owner: "履约组",
                body: "门店退件入库和验收",
              })
            ).page,
          ).path,
        );
        await post("/pages/verify", { page: domain, publish: true });
        const sourceId = await owner.uploadSource(
          id,
          "退件 SOP.md",
          "# 代收\n\n异店退件在仓库接收时触发 receiveParcel，投递 ParcelReceived。",
        );
        const sop = "wiki/concepts/returns.md",
          service = "wiki/sources/callback.md",
          consumer = "wiki/sources/tasks.md";
        await seed(
          owner,
          id,
          sop,
          `---\ntype: concept\ntitle: 退件政策\nstatus: stable\nsources:\n  - resource: doc://${sourceId}\n---\n\n## 规则\n\n异店退件由履约组验收，见[接货程序](../sources/callback.md)。`,
        );
        const code = `---\ntype: source-summary\ntitle: 仓库接货\nstatus: stable\n---\n\n## 入库\n\nfunction receiveParcel(id) { publish("ParcelReceived", id); }`;
        await seed(owner, id, service, code);
        await seed(
          owner,
          id,
          consumer,
          `---\ntype: source-summary\ntitle: 验收任务\nstatus: stable\n---\n\n## 消息处理\n\nsubscribe("ParcelReceived", startTask);`,
        );
        await seed(
          owner,
          id,
          "wiki/concepts/unrelated.md",
          "---\ntype: concept\ntitle: 其他业务\n---\n\n## 操作\n\n发票抬头修改。",
        );
        const discovered = await post("/scenarios/compile", {
          query: "异店的退件怎么代收？",
        });
        expect(recs(discovered.candidates).some((c) => c.page === sop)).toBe(
          true,
        );
        const bySymbol = await post("/scenarios/compile", {
          query: "查一下 receiveParcel 的实现",
        });
        expect(recs(bySymbol.candidates).some((c) => c.page === service)).toBe(
          true,
        );
        expect(
          (await post("/scenarios/compile", { query: "办理退件报销" }))
            .candidates,
        ).toEqual([]);
        const req = {
          title: "跨店退货",
          owner: "履约组",
          domain,
          query: "异店退件",
          sourceIds: [sourceId],
          environment: "华东 / 正式",
          autoUpdate: true,
        };
        const plan = await api.mcpTool(
          "kb_compile_scenario",
          req,
          "?profile=agent&kbId=" + id,
        );
        const draft = asRecord(plan.draft);
        expect(
          recs(plan.candidates)
            .map((p) => p.page)
            .sort(),
        ).toEqual([sop, service, consumer].sort());
        expect(
          recs(plan.candidates).some((p) => p.match === "identifier"),
        ).toBe(true);
        expect(recs(plan.relations)).toContain({
          from: sop,
          to: consumer,
          via: "ParcelReceived",
        });
        expect(draft.body).toContain("异店退件");
        expect(asRecord(draft.research).environment).toBe("华东 / 正式");
        expect(
          recs((await owner.get(kb(id, "/scenarios"))).items),
        ).toHaveLength(0);
        const scene = String(
          asRecord(
            (await api.mcpTool("kb_save_scenario", draft, "?kbId=" + id)).page,
          ).path,
        );
        await post("/pages/verify", { page: scene, publish: true });
        const md = await pageMd(owner, id, scene);
        expect(md).toContain("ParcelReceived");
        expect(md).toContain("见接货程序。");
        expect(md).not.toContain("](../sources/callback.md)");
        expect(md).toContain("doc://" + sourceId);
        expect(
          recs(asRecord((await api.getPage(id, scene)).page).sources)[0]
            ?.resource,
        ).toBe("doc://" + sourceId);
        const plan2 = await post("/scenarios/compile", { scenario: scene });
        await seed(
          owner,
          id,
          service,
          code.replace("publish(", "producer.publish("),
        );
        await post("/scenarios", asRecord(plan2.draft), 409);
        const next = asRecord(
          (await post("/scenarios/compile", { scenario: scene })).draft,
        );
        const candidate = asRecord((await post("/scenarios", next)).proposal);
        expect(candidate.status).toBe("open");
        await seed(
          owner,
          id,
          service,
          code.replace("publish(", "newProducer.publish("),
        );
        await post("/proposals/" + candidate.id + "/approve", {}, 409);
        expect(await pageMd(owner, id, scene)).toBe(md);
        await post("/proposals/" + candidate.id + "/reject", {
          note: "依据版本已变化，需要重新编纂",
        });
        await owner.del(kb(id, "/sources/" + sourceId));
        const stale = recs((await owner.get(kb(id, "/scenarios"))).items)[0]!;
        expect(recs(stale.evidence).some((e) => e.state === "missing")).toBe(
          true,
        );
        await post("/pages/verify", { page: scene }, 400);
        const narrow = (page: string) => {
          const chains = Array.isArray(draft.chains)
            ? recs(draft.chains)
                .map((chain) => ({
                  ...chain,
                  steps: recs(chain.steps).filter((step) => step.page === page),
                }))
                .filter((chain) => chain.steps.length > 0)
            : undefined;
          return {
            ...draft,
            title: "验收任务",
            steps: recs(draft.steps).filter((step) => step.page === page),
            chains: chains?.length ? chains : undefined,
          };
        };
        await post("/scenarios", narrow(sop), 409);
        const chosen = asRecord(
          (await post("/scenarios", narrow(consumer))).page,
        );
        expect(chosen.status).toBe("draft");
        expect(chosen.markdown).not.toContain("doc://" + sourceId);
      },
    );

    test(
      "scenario lifecycle via built CLI, MCP and portable OKF with honest evaluation history",
      { timeout: 30_000 },
      async () => {
        const id = await mkKb(owner, "Cli flows", "hybrid", "zh");
        const dir = harness.tmpDir("kb-scenario-commands-");
        const key = await owner.createKey({
          name: "Scenario CLI",
          role: "editor",
          scopes: ["kb:read", "kb:write"],
          allowedKbIds: [id],
        });
        const run = async (...args: string[]) => {
          const result = await runCliAsync(
            [...args, "--json"],
            dir,
            cleanEnv({
              OKFKB_SERVER_URL: baseUrl,
              OKFKB_API_KEY: key.secretKey,
              OKFKB_CONFIG_DIR: dir,
            }),
          );
          expect(result.stderr).toBe("");
          expect(result.exitCode).toBe(0);
          return asRecord(JSON.parse(result.stdout));
        };
        const cli = (...args: string[]) => run("scenario", ...args, "--kb", id);
        const domainData = {
          title: "订单",
          owner: "运营",
          body: "订单受理及结算规则。",
        };
        await Bun.write(dir + "/domain.json", JSON.stringify(domainData));
        const domainPage = asRecord(
          (await cli("domain", "--file", "domain.json")).page,
        );
        const domain = String(domainPage.path);
        expect(recs((await cli("domains")).domains)[0]?.path).toBe(domain);
        await run(
          "kb",
          "verify",
          id,
          domain,
          "--publish",
          "--expected-version",
          String(domainPage.versionHash),
        );
        const rule = "wiki/concepts/dispatch.md";
        await owner.post(kb(id, "/import/okf"), {
          files: [
            {
              path: "raw/dispatch.md",
              content: "# 交接\n\n交接后立即扫描条码。",
            },
          ],
        });
        await seed(
          owner,
          id,
          rule,
          "---\ntitle: 扫描操作\ntype: concept\nstatus: stable\nsources:\n  - resource: /raw/dispatch.md\n---\n\n## 时效\n\n交接时登记运单号。",
        );
        const result = await cli(
          "compile",
          "交接",
          "--domain",
          domain,
          "--title",
          "登记运单",
          "--alias",
          "运单录入",
          "--page",
          rule,
          "--environment",
          "国内仓",
          "--save",
        );
        const target = asRecord(result.page);
        const scene = String(target.path);
        expect((await cli("show", scene)).state).toBe("draft");
        expect(
          recs((await cli("list", "--domain", domain)).items)[0]?.path,
        ).toBe(scene);
        await run(
          "kb",
          "verify",
          id,
          scene,
          "--publish",
          "--expected-version",
          String(target.versionHash),
        );
        expect(
          (
            await cli(
              "evidence",
              scene,
              "--resource",
              "/raw/dispatch.md",
              "--start-line",
              "3",
            )
          ).text,
        ).toContain("扫描条码");
        const sample = [
          {
            query: "运单录入",
            expected: [scene],
            requiredPages: [rule],
            requiredFacts: ["登记运单号"],
          },
        ];
        await Bun.write(dir + "/tasks.json", JSON.stringify(sample));
        const score = await run(
          "eval-scenarios",
          "tasks.json",
          "--kb",
          id,
          "--save",
          "流程验收",
        );
        expect(score.passed).toBe(1);
        expect(
          recs((await run("eval-scenarios", "--kb", id, "--list")).items)[0]
            ?.id,
        ).toBe(score.id);
        expect(
          (await run("eval-scenarios", "--kb", id, "--show", String(score.id)))
            .passed,
        ).toBe(1);
        expect(
          (
            await run(
              "eval-scenarios",
              "--kb",
              id,
              "--replay",
              String(score.id),
            )
          ).passed,
        ).toBe(1);
        const dump = recs((await api.get(kb(id, "/export/okf"))).files);
        const folder = dir + "/vault";
        for (const f of dump)
          await Bun.write(folder + "/" + f.path, String(f.content));
        expect(
          (await run("scenario", "show", scene, "--local", folder)).state,
        ).toBe("ready");
        expect(
          (await run("eval-scenarios", "tasks.json", "--local", folder)).passed,
        ).toBe(1);
        await Bun.write(folder + "/raw/dispatch.md", "交接后两个小时内扫码。");
        expect(
          (await run("scenario", "show", scene, "--local", folder)).state,
        ).toBe("review");
        expect(
          (await run("eval-scenarios", "tasks.json", "--local", folder)).passed,
        ).toBe(0);
        const existing = asRecord(
          (await cli("compile", "--scenario", scene)).draft,
        );
        await Bun.write(
          dir + "/revision.json",
          JSON.stringify({ ...existing, owner: "渠道运营" }),
        );
        const proposal = asRecord(
          (await cli("save", "--file", "revision.json")).proposal,
        );
        expect(proposal.status).toBe("open");
        await api.mcpTool("kb_review_proposal", {
          kbId: id,
          proposalId: proposal.id,
          decision: "approve",
          note: "已确认责任人",
        });
        expect((await cli("show", scene)).owner).toBe("渠道运营");
        expect((await cli("show", scene)).state).toBe("review");
      },
    );

    test("Multi-field BM25 bilingual aliases search + 1-hop epistemic graph expansion (SUPERSEDES promotion, CONTRADICTS alerts, viaEdges, graphBoost, trustTier)", async () => {
      const kbId = await mkKb(owner, "Epistemic Graph & Aliases KB");

      await seed(
        owner,
        kbId,
        "architecture/key-rotation-v2.md",
        `---\ntype: Architecture\ntitle: Key Rotation V2\ndescription: Active Ed25519 key rotation service.\nstatus: stable\nx-kc-supersedes:\n  - architecture/key-rotation-v1.md\nverified:\n  - by: human:alice\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Key Rotation V2\n\n## Rotation Schedule\n\nRotates Ed25519 signing keys automatically every 24 hours.\n`,
      );
      await seed(
        owner,
        kbId,
        "architecture/key-rotation-v1.md",
        `---\ntype: Architecture\ntitle: Key Rotation V1 Legacy\ndescription: Deprecated static HMAC key rotation.\nstatus: deprecated\nsuperseded_by: architecture/key-rotation-v2.md\nverified:\n  - by: okf-kb/compiler\n    at: "2026-06-01T00:00:00Z"\n---\n\n# Key Rotation V1 Legacy\n\n## Legacy Rotation\n\nThe legacyEdgeRouterToken991 verifier checked static HMAC secrets before migration.\n`,
      );
      await seed(
        owner,
        kbId,
        "architecture/edge-router-v2.md",
        `---\ntype: Architecture\ntitle: Edge Router V2\ndescription: Zero-trust Ed25519 routing gateway.\nstatus: stable\naliases:\n  - 边缘路由网关\n  - ZeroTrustEdgeGW\ntags:\n  - gateway\n  - ed25519\nverified:\n  - by: human:alice\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Edge Router V2\n\n## Signature Policy\n\nEdge Router V2 enforces Ed25519 signing keys with automatic 24-hour rotation across regional clusters.\n`,
      );
      await seed(
        owner,
        kbId,
        "architecture/edge-router-conflict.md",
        `---\ntype: Architecture\ntitle: Edge Router Conflict Draft\ndescription: Conflicting proposal asserting permanent signing keys.\nstatus: draft\nx-kc-contradicts:\n  - architecture/edge-router-v2.md\n---\n\n# Edge Router Conflict Draft\n\n## Permanent Key Assertion\n\nClaims regional edge gateways disable key expiration permanently.\n`,
      );

      const aliasSearch = await api.search(kbId, "边缘路由网关", {
        mode: "graph",
        expandHops: 1,
      });
      expect(aliasSearch.expandHops).toBe(1);
      const aliasHits = recs(aliasSearch.results);
      const v2AliasHit = aliasHits.find(
        (h) => h.page === "architecture/edge-router-v2.md",
      );
      expect(v2AliasHit).toBeDefined();
      expect(asArray(v2AliasHit?.aliases)).toContain("边缘路由网关");
      expect(v2AliasHit?.trustTier).toBe("human-reviewed");

      const conflictHit = aliasHits.find(
        (h) => h.page === "architecture/edge-router-conflict.md",
      );
      expect(conflictHit).toBeDefined();
      expect(conflictHit?.trustTier).toBe("unverified");
      expect(Number(conflictHit?.graphBoost)).toBeGreaterThan(0);
      expect(
        recs(conflictHit?.viaEdges).some(
          (e) =>
            e.type === "contradicts" &&
            e.from === "architecture/edge-router-v2.md",
        ),
      ).toBe(true);
      expect(
        recs(aliasSearch.epistemicAlerts).some((a) => a.type === "contradicts"),
      ).toBe(true);

      const supSearch = await api.search(kbId, "legacyEdgeRouterToken991", {
        mode: "graph",
        expandHops: 1,
      });
      const supHits = recs(supSearch.results);
      const v1Idx = supHits.findIndex(
        (h) => h.page === "architecture/key-rotation-v1.md",
      );
      const v2Idx = supHits.findIndex(
        (h) => h.page === "architecture/key-rotation-v2.md",
      );
      expect(v1Idx).toBeGreaterThanOrEqual(0);
      expect(v2Idx).toBeGreaterThanOrEqual(0);
      expect(v2Idx).toBeLessThan(v1Idx);
      expect(supHits[v1Idx]?.trustTier).toBe("machine-confirmed");
      expect(supHits[v2Idx]?.trustTier).toBe("human-reviewed");
      expect(Number(supHits[v2Idx]?.graphBoost)).toBeGreaterThan(0);
      expect(supHits[v2Idx]?.graphExpanded).toBe(true);
      expect(
        recs(supHits[v2Idx]?.viaEdges).some(
          (e) =>
            e.type === "supersedes" &&
            e.from === "architecture/key-rotation-v1.md",
        ),
      ).toBe(true);
      expect(
        recs(supSearch.epistemicAlerts).some((a) => a.type === "supersedes"),
      ).toBe(true);

      const bm25Only = await api.search(kbId, "legacyEdgeRouterToken991", {
        mode: "bm25",
      });
      expect(bm25Only.expandHops).toBe(0);
      expect(asArray(bm25Only.epistemicAlerts)).toHaveLength(0);
      expect(
        recs(bm25Only.results).some(
          (h) => h.page === "architecture/key-rotation-v2.md",
        ),
      ).toBe(false);
    });

    test("MCP workspace and knowledge base scopes narrow the caller's accessible libraries", async () => {
      const ws = await owner.post(
        "/api/v1/workspaces",
        { name: "Merchant operations" },
        201,
      );
      const team = String(asRecord(ws.workspace).id);
      const a = await owner.createKb({ name: "Settlement" }, team);
      const b = await owner.createKb({ name: "Policies" }, team);
      const other = await mkKb(owner, "Settlement");
      const path = "wiki/limits.md";
      const body = mdDoc(
        "Guide",
        "Operations",
        "Settlement policy",
        "## Limits\n\nmerchantGatePolicy574\n",
      );
      for (const id of [a, b, other]) await seed(owner, id, path, body);
      const q = `?workspaceId=${team}`;
      const ids = recs((await owner.mcpTool("kb_list_kbs", {}, q)).kbs).map(
        (x) => x.id,
      );
      expect(ids.sort()).toEqual([a, b].sort());
      const result = await owner.mcpTool(
        "kb_search",
        { query: "merchantGatePolicy574" },
        "",
        { "X-OKF-Workspace-Id": team },
      );
      expect(new Set(recs(result.results).map((x) => x.kbId))).toEqual(
        new Set([a, b]),
      );
      const read = (kbId: string, scope: string) =>
        owner.mcp(
          "tools/call",
          {
            name: "kb_read",
            arguments: { kbId, page: path, sections: ["limits"] },
          },
          scope,
        );
      expect(asRecord((await read(other, q)).json?.result).isError).toBe(true);
      expect(asRecord((await read(b, `?kbId=${a}`)).json?.result).isError).toBe(
        true,
      );
      const key = await owner.createKey(
        { name: "Single library", role: "viewer", allowedKbIds: [a] },
        team,
      );
      const limited = createClient(baseUrl, { token: key.secretKey });
      expect(
        recs((await limited.mcpTool("kb_list_kbs", {}, q)).kbs).map(
          (x) => x.id,
        ),
      ).toEqual([a]);
      expect(
        (await limited.mcp("tools/list", {}, q + `&kbId=${b}`)).status,
      ).toBe(403);
    });

    test("Raw source_chunk fallback is fenced in <untrusted-snippet> with untrusted: true when includeRaw: true and excluded when includeRaw: false", async () => {
      const kbId = await mkKb(owner, "Untrusted Raw Snippet KB");
      const rawSrcId = await owner.uploadSource(
        kbId,
        "raw-telemetry.md",
        "# Raw Telemetry Notes\n\nUnique marker zephyrRawFallback404 with <script>alert('xss')</script> payload.\n",
      );

      const original = await api.get(kb(kbId, `/sources/${rawSrcId}/content`));
      expect(original.untrusted).toBe(true);
      expect(original.markdown).toContain("<script>");
      const read = await api.mcpTool("kb_read", {
        kbId,
        page: `sources/${rawSrcId}`,
        sections: ["chunk-0"],
      });
      expect(recs(read.sections)[0]?.content).toContain("<untrusted-snippet ");
      expect(recs(read.sections)[0]?.content).not.toContain("<script");

      const withRaw = await api.search(kbId, "zephyrRawFallback404", {
        mode: "graph",
        includeRaw: true,
      });
      const chunkHit = recs(withRaw.results).find(
        (h) => h.kind === "source_chunk" && h.sourceId === rawSrcId,
      );
      expect(chunkHit).toBeDefined();
      expect(chunkHit?.untrusted).toBe(true);
      const snippet = String(chunkHit?.content ?? "");
      expect(snippet).toMatch(
        /^<untrusted-snippet source="[^"]+">[\s\S]*<\/untrusted-snippet>$/u,
      );
      expect(snippet).toContain("&lt;script");
      expect(snippet).toContain("&#39;xss&#39;");
      expect(snippet).not.toContain("<script");

      const withoutRaw = await api.search(kbId, "zephyrRawFallback404", {
        mode: "graph",
        includeRaw: false,
      });
      expect(
        recs(withoutRaw.results).some((h) => h.kind === "source_chunk"),
      ).toBe(false);
    });

    test("KC bundle keeps authored indexes and historical sources outside editable pages and default retrieval", async () => {
      const kbId = await mkKb(owner, "Imported KC vault");
      const raw = "raw/notes.md";
      const target = "wiki/concepts/Cost policy.md";
      const summary = "wiki/sources/Cost report.md";
      const marker = "sourceMarker421";
      const staleClaim = "Quota is 30";
      const files = [
        { path: "index.md", content: "# Files\n\nCurated reading order\n" },
        { path: "purpose.md", content: "# Scope\n" },
        { path: "log.md", content: "# Journal\n" },
        {
          path: raw,
          content: "# Notes\n\nsourceMarker421 <example>\n\nQuota is 30\n",
        },
        {
          path: target,
          content: mdDoc(
            "Concept",
            "Cost policy",
            "Quota rules.",
            "## Limit\n\nQuota is 30. [Journal](../../log.md) [Notes](../../raw/notes.md)\n",
          ),
        },
        {
          path: summary,
          content: mdDoc(
            "Source Summary",
            "Cost report",
            "Cost review.",
            "## Quota\n\nQuota is 30.\n",
          ),
        },
      ];
      const imported = await api.post(kb(kbId, "/import/okf"), { files });
      expect(imported.pageCount).toBe(2);
      const overview = await api.get("/api/v1/workspaces/ws-default/overview");
      const stats = asRecord(
        recs(overview.kbs).find((k) => k.id === kbId)?.stats,
      );
      expect(stats.sourceCount).toBe(1);
      expect(stats.pendingSourceCount).toBe(0);
      expect(
        recs((await api.get(kb(kbId, "/raw-files"))).files).map((f) => f.path),
      ).toEqual([raw]);
      const exported = recs((await api.get(kb(kbId, "/export/okf"))).files);
      expect(exported.find((file) => file.path === "index.md")?.content).toBe(
        files[0]!.content,
      );
      expect(exported.find((file) => file.path === raw)?.content).toBe(
        files[3]!.content,
      );
      expect(exported.some((file) => file.path === "raw/index.md")).toBe(false);
      const resource = await api.mcp("resources/read", {
        uri: `okf://kbs/${kbId}/graph`,
      });
      const graph = JSON.parse(
        String(recs(asRecord(resource.json?.result).contents)[0]?.text),
      );
      const original = recs(graph.nodes).find((n) => n.id === "raw/notes");
      expect(original?.untrusted).toBe(true);
      expect(original?.body).toContain("&lt;example&gt;");
      const lint = await api.get(kb(kbId, "/lint"));
      expect(
        recs(lint.warnings).filter((w) => w.code === "broken_link"),
      ).toHaveLength(0);
      for (const mode of ["bm25", "exact", "graph"]) {
        const scoped = await api.search(kbId, marker, { mode });
        expect(recs(scoped.results).some((h) => h.page === raw)).toBe(false);
        const explicit = await api.search(kbId, marker, {
          mode,
          includeRaw: true,
        });
        const hit = recs(explicit.results).find((h) => h.page === raw);
        expect(hit?.untrusted).toBe(true);
        expect(String(hit?.content)).toContain("&lt;example&gt;");
      }
      const sweep = { targetPath: target, staleClaim, newFact: "Quota is 40" };
      const preview = await api.post(kb(kbId, "/facts/sweep"), sweep);
      expect(
        recs(preview.historicalPreserved)
          .map((p) => p.path)
          .sort(),
      ).toEqual([raw, summary]);
      expect(preview.restatements).toEqual([]);
      await seed(
        owner,
        kbId,
        "wiki/other/Link.md",
        mdDoc(
          "Guide",
          "Link",
          "Resolution",
          "## Links\n\n[Missing](notes.md) and `[Example](../../raw/notes.md)`. See [[Cost policy]].\n",
        ),
      );
      const links = recs((await api.get(kb(kbId, "/graph"))).nodes).find(
        (n) => n.id === "wiki/other/Link",
      );
      expect(links?.links).toEqual(["wiki/concepts/Cost policy"]);
      await api.post(
        kb(kbId, "/facts/sweep"),
        { ...sweep, targetPath: summary, staleClaim: "unmatched claim" },
        400,
      );
    });

    test("OKF v0.3 YAML security rejects anchors, aliases, and merge keys; linter detects all 10 lint codes", async () => {
      const anchorMd =
        "---\ntype: Reference\ntitle: &t Anchor Attack\ndescription: Malicious anchor.\n---\n\n# Anchor Attack\n\nBody.\n";
      const aliasMd =
        "---\ntype: Reference\ntitle: Alias Attack\ntags:\n  - *ref\n---\n\n# Alias Attack\n\nBody.\n";
      const mergeMd =
        "---\ntype: Reference\ntitle: Merge Attack\n<<: { status: stable }\n---\n\n# Merge Attack\n\nBody.\n";

      for (const [md, needle] of [
        [anchorMd, "anchor"],
        [aliasMd, "alias"],
        [mergeMd, "merge"],
      ] as const) {
        const res = validateOkfFrontmatter(md);
        expect(res.valid).toBe(false);
        if (!res.valid) {
          expect(res.issues[0]?.code).toBe("invalid_yaml");
          expect(res.issues[0]?.message.toLowerCase()).toContain(needle);
        }
      }

      const kbId = await mkKb(owner, "YAML Security & 10 Lint Codes KB");
      const putAnchor = await owner.putPage(
        kbId,
        "security/yaml-anchor.md",
        anchorMd,
      );
      expect(putAnchor.repaired).toBe(true);
      const storedAnchorMd = String(asRecord(putAnchor.page).markdown);
      expect(storedAnchorMd).not.toContain("&t");
      expect(asRecord(putAnchor.validation).valid).toBe(true);

      const st = runtime.kbService.storageManager.getKbStorage(kbId);
      await st.write("security/raw-merge.md", mergeMd);
      const rawRead = await api.getPage(kbId, "security/raw-merge.md");
      const rawVal = asRecord(rawRead.validation);
      expect(rawVal.valid).toBe(false);
      expect(
        recs(rawVal.issues).some(
          (i) =>
            i.code === "invalid_yaml" &&
            String(i.message).toLowerCase().includes("merge"),
        ),
      ).toBe(true);

      const leakedToken = "ghp_0123456789abcdefghij0123456789abcd";
      await seed(
        owner,
        kbId,
        "guides/all-lint-issues.md",
        `---\ntype: Reference\ntitle: Lint Torture Page\ndescription: Exercises multiple OKF v0.3 lint checks.\nstatus: draft\nstale_after: "2020-01-01"\ngenerated:\n  by: okf-kb/compiler\n  at: "2026-06-15T12:00:00Z"\nverified:\n  - by: human:reviewer\n    at: "2026-06-01T08:00:00Z"\n---\n\n# Lint Torture Page\n\n## Findings\n\nSecret sample: ${leakedToken} and /Users/alice/secrets.env.\nBroken link: [Missing Doc](../specs/missing-target.md).\nDangling citation[^missing-fn].\n\n| Col | Ref |\n| --- | --- |\n| A | [[SomePage\\|Alias]] |\n\n\`\`\`mermaid\nnotValidHeader\n  A --> B\n\`\`\`\n`,
      );
      await seed(
        owner,
        kbId,
        "analysis/bad-computation.md",
        `---\ntype: Attested Computation\ntitle: Missing Computation Evidence\ndescription: Declares Attested Computation without computation field or heading.\nstatus: draft\n---\n\n# Missing Computation Evidence\n\n## Result\n\nOutput was 42 without attested computation metadata.\n`,
      );
      await st.runBatch(
        "Write reserved log",
        async (fs) => {
          await fs.write(
            "log.md",
            "---\ntitle: Reserved Log With Frontmatter\n---\n\n# Activity Log\n\n## 2026-06-01\n\n- Entry\n",
          );
        },
        { authorName: "e2e" },
      );
      const headSha = await st.getHeadSha();
      if (headSha) runtime.kbService.storageManager.setHeadSha(kbId, headSha);

      const lint = await api.get(kb(kbId, "/lint"));
      const codes = new Set(recs(lint.warnings).map((w) => String(w.code)));
      for (const expected of [
        "broken_link",
        "orphan_page",
        "expired_stale_after",
        "invalid_mermaid",
        "stale_verification",
        "dlp_leak",
        "table_escaped_pipe",
        "dangling_footnote",
        "invalid_attested_computation",
        "reserved_file_frontmatter",
      ]) {
        expect(codes.has(expected)).toBe(true);
      }
    });

    test("POST /api/v1/kbs/:kbId/pages/verify stamps human-reviewed and bumps newest-first log.md", async () => {
      const kbId = await mkKb(owner, "Human Verification KB");
      const targetPage = "guides/release-checklist.md";
      await seed(
        owner,
        kbId,
        targetPage,
        mdDoc(
          "Runbook",
          "Release Checklist",
          "Production rollout verification checklist.",
          "## Pre-Flight\n\nRun migrations and readiness checks before rollout.",
          "draft",
        ),
      );
      const st = runtime.kbService.storageManager.getKbStorage(kbId);
      await st.runBatch(
        "Seed older log.md",
        async (fs) => {
          await fs.write(
            "log.md",
            "# Activity Log\n\n## 2025-01-10\n\n- **seed** | Initial historical log entry\n",
          );
        },
        { authorName: "e2e" },
      );
      const preSha = await st.getHeadSha();
      if (preSha) runtime.kbService.storageManager.setHeadSha(kbId, preSha);

      const res = await api.post(kb(kbId, "/pages/verify"), {
        page: targetPage,
        humanId: "sre-lead",
        note: "Verified for Q4 release",
      });
      expect(res.kbId).toBe(kbId);
      expect(res.page).toBe(targetPage);
      expect(res.verifiedBy).toBe("human:sre-lead");
      expect(res.trustTier).toBe("human-reviewed");
      expect(typeof res.verifiedAt).toBe("string");
      expect(String(res.commitSha ?? "").length).toBeGreaterThan(6);

      const fetched = await api.getPage(kbId, targetPage);
      const pg = asRecord(fetched.page);
      expect(pg.trustTier).toBe("human-reviewed");
      expect(String(pg.markdown)).toContain("human:sre-lead");
      const updated = await api.putPage(
        kbId,
        targetPage,
        String(pg.markdown) + "\nCheck service health again.\n",
      );
      expect(asRecord(updated.page).trustTier).toBe("unverified");
      expect(String(asRecord(updated.page).markdown)).toContain(
        "human:sre-lead",
      );
      expect(
        (await api.post(kb(kbId, "/pages/verify"), { page: targetPage }))
          .trustTier,
      ).toBe("human-reviewed");

      const logContent = await st.read("log.md");
      const today = String(res.verifiedAt).slice(0, 10);
      const todayHeader = `## ${today}`;
      expect(logContent).toContain(todayHeader);
      expect(logContent).toContain("Verified `guides/release-checklist.md`");
      expect(logContent.indexOf(todayHeader)).toBeLessThan(
        logContent.indexOf("## 2025-01-10"),
      );
    });

    test("POST /api/v1/kbs/:kbId/migrate-v03 supports dry-run and apply with portableLinks converting [[wikilink]] to relative .md", async () => {
      const kbId = await mkKb(owner, "Migrate v0.3 KB");
      await seed(
        owner,
        kbId,
        "guides/target-spec.md",
        mdDoc(
          "Architecture",
          "Target Spec",
          "Target specification page.",
          "## Contract\n\nCanonical contract details.",
        ),
      );
      const legacyPage = "architecture/legacy-doc.md";
      const legacyMd = `---\ntype: Architecture\ntitle: Legacy Doc\ndescription: Uses bare epistemic keys and wikilinks.\nstatus: stable\nsupersedes:\n  - guides/target-spec.md\n---\n\n# Legacy Doc\n\n## References\n\nSee [[target-spec|Target Spec Link]] and keep \`[[target-spec]]\` literal.\n`;
      const st = runtime.kbService.storageManager.getKbStorage(kbId);
      await st.runBatch(
        "Seed legacy v0.2 artifacts",
        async (fs) => {
          await fs.write(legacyPage, legacyMd);
          await fs.write(
            "log.md",
            "---\ntitle: Old Log\n---\n\n# Activity Log\n\n## [2025-02-01] init | Older entry\n\n## [2026-03-15] update | Newer entry\n",
          );
        },
        { authorName: "e2e" },
      );
      const sha = await st.getHeadSha();
      if (sha) runtime.kbService.storageManager.setHeadSha(kbId, sha);

      const dry = await api.post(kb(kbId, "/migrate-v03"), {
        dryRun: true,
        portableLinks: true,
      });
      expect(dry.kbId).toBe(kbId);
      expect(dry.dryRun).toBe(true);
      expect(dry.commitSha).toBeNull();
      expect(asArray(dry.migratedPages)).toContain(legacyPage);
      expect(asArray(dry.migratedPages)).toContain("log.md");
      expect(Number(dry.portableLinksConverted)).toBeGreaterThanOrEqual(1);
      expect(await st.read(legacyPage)).toContain(
        "[[target-spec|Target Spec Link]]",
      );

      const applied = await api.post(kb(kbId, "/migrate-v03"), {
        dryRun: false,
        portableLinks: true,
        commitMessage: "Upgrade KB bundle to OKF v0.3",
      });
      expect(applied.dryRun).toBe(false);
      expect(String(applied.commitSha ?? "").length).toBeGreaterThan(6);
      expect(Number(applied.portableLinksConverted)).toBeGreaterThanOrEqual(1);

      const migratedDoc = await pageMd(api, kbId, legacyPage);
      expect(migratedDoc).toContain("x-kc-supersedes:");
      expect(migratedDoc).toContain(
        "[Target Spec Link](../guides/target-spec.md)",
      );
      expect(migratedDoc).toContain("`[[target-spec]]`");

      const migratedLog = await st.read("log.md");
      expect(migratedLog.startsWith("---")).toBe(false);
      expect(migratedLog).toContain("## 2026-03-15");
      expect(migratedLog).toContain("## 2025-02-01");
      expect(migratedLog.indexOf("## 2026-03-15")).toBeLessThan(
        migratedLog.indexOf("## 2025-02-01"),
      );
    });

    test("POST /api/v1/kbs/:kbId/facts/sweep preserves inline/fenced code spans and supports replaceRestatementsWithLink: true", async () => {
      const kbId = await mkKb(owner, "Fact Sweep Code Preservation KB");
      const stale = "Default RPC timeout is 15s";
      const nextFact = "Default RPC timeout is 45s";
      const authPath = "architecture/rpc-timeout.md";
      const restatePath = "runbooks/rpc-triage.md";
      const histPath = "archive/2024-timeout-postmortem.md";

      await seed(
        owner,
        kbId,
        authPath,
        mdDoc(
          "Architecture",
          "RPC Timeout Policy",
          "Authoritative RPC timeout policy.",
          `## Timeout Contract\n\n${stale} across internal gRPC gateways. Keep inline literal \`${stale}\` unchanged.\n\n\`\`\`text\n${stale}\n\`\`\``,
        ),
      );
      await seed(
        owner,
        kbId,
        restatePath,
        mdDoc(
          "Runbook",
          "RPC Triage Guide",
          "Operational guide referencing timeout behavior.",
          `## Diagnostics\n\nCheck timeouts because ${stale} in production.\n\n\`\`\`bash\necho "${stale}"\n\`\`\``,
          "draft",
        ),
      );
      await seed(
        owner,
        kbId,
        histPath,
        mdDoc(
          "Archive",
          "2024 Timeout Postmortem",
          "Historical incident postmortem.",
          `## Summary\n\nDuring the outage, ${stale}.`,
          "deprecated",
        ),
      );

      const res = await api.post(
        kb(kbId, "/facts/sweep"),
        {
          targetPath: authPath,
          staleClaim: stale,
          newFact: nextFact,
          replaceRestatementsWithLink: true,
          applyAsProposals: true,
        },
        201,
      );
      expect(res.applied).toBe(true);
      const props = recs(res.createdProposals);
      expect(props).toHaveLength(2);

      const authProp = props.find((p) => p.classification === "authoritative");
      const authAfter = String(authProp?.proposedMarkdown ?? "");
      expect(authAfter).toContain(
        `${nextFact} across internal gRPC gateways. Keep inline literal \`${stale}\` unchanged.`,
      );
      expect(authAfter).toContain(`\`\`\`text\n${stale}\n\`\`\``);

      const restateProp = props.find((p) => p.classification === "restatement");
      const restateAfter = String(restateProp?.proposedMarkdown ?? "");
      expect(restateAfter).toContain(
        "[RPC Timeout Policy](../architecture/rpc-timeout.md)",
      );
      expect(restateAfter).not.toContain(nextFact);
      expect(restateAfter).toContain(`\`\`\`bash\necho "${stale}"\n\`\`\``);

      expect(recs(res.historicalPreserved).map((h) => h.path)).toEqual([
        histPath,
      ]);
      expect(await pageMd(api, kbId, histPath)).toContain(stale);
    });

    test("POST /api/v1/kbs/:kbId/pages/check-duplicate with aliases returns createSafety exists | probable | unknown", async () => {
      const kbId = await mkKb(owner, "Duplicate Safety Aliases KB");
      const canonicalPath = "architecture/token-bucket-limiter.md";
      await seed(
        owner,
        kbId,
        canonicalPath,
        `---\ntype: Architecture\ntitle: Token Bucket Rate Limiter\ndescription: Sliding window burst quota limiter.\nstatus: stable\naliases:\n  - 令牌桶限流器\n  - Burst Quota Guard\ntags:\n  - rate-limit\n  - quota\n---\n\n# Token Bucket Rate Limiter\n\n## Enforcement\n\nEnforces per-tenant burst quotas with atomic Redis counters.\n`,
      );

      const exactAlias = await api.post(kb(kbId, "/pages/check-duplicate"), {
        title: "API Quota Control",
        aliases: ["令牌桶限流器"],
        markdown: mdDoc(
          "Architecture",
          "API Quota Control",
          "Controls API traffic.",
          "## Rules\n\nLimits requests per minute.",
          "draft",
        ),
      });
      expect(exactAlias.createSafety).toBe("exists");
      expect(exactAlias.hasDuplicates).toBe(true);
      expect(recs(exactAlias.candidates)[0]?.path).toBe(canonicalPath);

      const probable = await api.post(kb(kbId, "/pages/check-duplicate"), {
        title: "Token Bucket Rate Limiter Architecture",
        markdown: mdDoc(
          "Architecture",
          "Token Bucket Rate Limiter Architecture",
          "Different prose about throttling.",
          "## Overview\n\nDescribes cluster ingress shaping across edge nodes.",
          "draft",
        ),
      });
      expect(probable.createSafety).toBe("probable");
      expect(probable.hasDuplicates).toBe(true);
      expect(recs(probable.candidates)[0]?.path).toBe(canonicalPath);

      const unknown = await api.post(kb(kbId, "/pages/check-duplicate"), {
        title: "Cryogenic Telescope Optics",
        aliases: ["低温望远镜校准"],
        markdown: mdDoc(
          "Concept",
          "Cryogenic Telescope Optics",
          "Liquid helium mirror calibration.",
          "## Calibration\n\nStabilize infrared mirror alignment at 4.2K.",
          "draft",
        ),
      });
      expect(unknown.createSafety).toBe("unknown");
      expect(unknown.hasDuplicates).toBe(false);
      expect(asArray(unknown.candidates)).toHaveLength(0);
    });

    test("POST /api/v1/kbs/:kbId/patterns/share and /patterns/pull enforce DLP blocking, entity anonymization, link defanging, and duplicate safety", async () => {
      const sourceKbId = await mkKb(owner, "Pattern Source KB");
      const hubKbId = await mkKb(owner, "Shared Patterns Hub KB");
      const consumerKbId = await mkKb(owner, "Pattern Consumer KB");

      const dirtyPage = "patterns/leaked-credentials.md";
      await seed(
        owner,
        sourceKbId,
        dirtyPage,
        mdDoc(
          "Pattern",
          "Leaked Credentials Pattern",
          "Contains secret token and private email.",
          "## Details\n\nToken ghp_0123456789abcdefghij0123456789abcd owned by alice@internal-corp.io.",
        ),
      );
      const blockedShare = await api.post(kb(sourceKbId, "/patterns/share"), {
        page: dirtyPage,
        targetKbId: hubKbId,
      });
      expect(blockedShare.blocked).toBe(true);
      expect(asArray(blockedShare.findings).length).toBeGreaterThanOrEqual(2);
      expect(blockedShare.commitSha).toBeUndefined();

      const cleanPage = "patterns/zero-downtime-migration.md";
      await seed(
        owner,
        sourceKbId,
        cleanPage,
        `---\ntype: Pattern\ntitle: Zero-Downtime Migration Pattern\ndescription: Reusable database migration blueprint.\nstatus: stable\nverified:\n  - by: human:bob-internal\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Zero-Downtime Migration Pattern\n\n## Playbook\n\nDeployed for AcmeCorp and MegaBankCore.\nSee [Internal Runbook](https://internal.corp.example/runbook), bare http://staging.corp.local/api, and [OKF Spec](https://github.com/okf/spec).\nScript location: /Users/bob/project/scripts/migrate.sh\n`,
      );

      const shared = await api.post(kb(sourceKbId, "/patterns/share"), {
        page: cleanPage,
        targetKbId: hubKbId,
        entityReplacements: { MegaBankCore: "Tier-1 Banking Platform" },
      });
      expect(shared.blocked).toBe(false);
      expect(asArray(shared.findings)).toHaveLength(0);
      expect(Number(shared.replacementsApplied)).toBeGreaterThanOrEqual(5);
      expect(String(shared.commitSha ?? "").length).toBeGreaterThan(6);

      const sanitized = String(shared.sanitizedMarkdown);
      expect(sanitized).toContain("Enterprise Commercial Account");
      expect(sanitized).toContain("Tier-1 Banking Platform");
      expect(sanitized).not.toContain("AcmeCorp");
      expect(sanitized).not.toContain("MegaBankCore");
      expect(sanitized).toContain("hxxps://internal.corp.example/runbook");
      expect(sanitized).toContain("hxxp://staging.corp.local/api");
      expect(sanitized).toContain("https://github.com/okf/spec");
      expect(sanitized).toContain("/workspace/project/scripts/migrate.sh");
      expect(sanitized).not.toContain("/Users/bob/");
      expect(sanitized).toContain("human:cloud-ce");
      expect(sanitized).not.toContain("human:bob-internal");

      expect(await pageMd(api, hubKbId, cleanPage)).toContain(
        "Tier-1 Banking Platform",
      );

      await api.go("POST", kb(sourceKbId, "/patterns/share"), 409, {
        page: cleanPage,
        targetKbId: hubKbId,
        targetPath: "patterns/duplicate-migration-copy.md",
      });

      await seed(
        owner,
        hubKbId,
        "patterns/circuit-breaker.md",
        mdDoc(
          "Pattern",
          "Circuit Breaker Pattern",
          "Resilient upstream fault isolation pattern.",
          "## Thresholds\n\nOpen the breaker after 5 consecutive upstream 5xx responses.",
        ),
      );
      await seed(
        owner,
        hubKbId,
        "patterns/hub-blocked.md",
        mdDoc(
          "Pattern",
          "Hub Blocked Pattern",
          "Accidentally includes an AWS key.",
          "## Leak\n\nKey AKIAIOSFODNN7EXAMPLE must be blocked on pull.",
        ),
      );

      const pull1 = await api.post(kb(consumerKbId, "/patterns/pull"), {
        sourceKbId: hubKbId,
        prefix: "patterns/",
      });
      expect(pull1.dryRun).toBe(false);
      expect(asArray(pull1.pulled).map(String).sort()).toEqual([
        "patterns/circuit-breaker.md",
        "patterns/zero-downtime-migration.md",
      ]);
      expect(asArray(pull1.skippedDuplicates)).toHaveLength(0);
      expect(recs(pull1.blocked).map((b) => b.page)).toEqual([
        "patterns/hub-blocked.md",
      ]);
      expect(String(pull1.commitSha ?? "").length).toBeGreaterThan(6);

      const pull2 = await api.post(kb(consumerKbId, "/patterns/pull"), {
        sourceKbId: hubKbId,
        prefix: "patterns/",
      });
      expect(asArray(pull2.pulled)).toHaveLength(0);
      expect(
        recs(pull2.skippedDuplicates)
          .map((s) => s.page)
          .sort(),
      ).toEqual([
        "patterns/circuit-breaker.md",
        "patterns/zero-downtime-migration.md",
      ]);
      expect(recs(pull2.blocked).map((b) => b.page)).toEqual([
        "patterns/hub-blocked.md",
      ]);
    });

    test("MCP tools kb_verify_page, kb_migrate_v03, kb_share_pattern, kb_pull_patterns, and kb_search in graph mode", async () => {
      const srcKbId = await mkKb(owner, "MCP v0.3 Source KB");
      const dstKbId = await mkKb(owner, "MCP v0.3 Target KB");
      const pullKbId = await mkKb(owner, "MCP v0.3 Consumer KB");

      await seed(
        owner,
        srcKbId,
        "patterns/retry-backoff.md",
        `---\ntype: Pattern\ntitle: Exponential Retry Backoff\ndescription: Jittered exponential backoff pattern.\nstatus: stable\naliases:\n  - 指数退避重试\n---\n\n# Exponential Retry Backoff\n\n## Strategy\n\nUsed at AcmeCorp with [[target-guide|Target Guide]] and jittered backoff.\n`,
      );
      await seed(
        owner,
        srcKbId,
        "patterns/target-guide.md",
        mdDoc(
          "Pattern",
          "Target Guide",
          "Companion resilience guide.",
          "## Details\n\nCompanion resilience checklist.",
        ),
      );
      await seed(
        owner,
        srcKbId,
        "patterns/legacy-retry.md",
        `---\ntype: Pattern\ntitle: Legacy Linear Retry\ndescription: Deprecated linear retry pattern.\nstatus: deprecated\nsuperseded_by: patterns/retry-backoff.md\n---\n\n# Legacy Linear Retry\n\n## Old Loop\n\nUses uniqueMcpLegacyRetry882 fixed intervals.\n`,
      );

      const verified = await api.mcpTool("kb_verify_page", {
        kbId: srcKbId,
        page: "patterns/retry-backoff.md",
        humanId: "mcp-reviewer",
        note: "Verified via MCP tool",
      });
      expect(verified.verifiedBy).toBe("human:mcp-reviewer");
      expect(verified.trustTier).toBe("human-reviewed");

      const migrated = await api.mcpTool("kb_migrate_v03", {
        kbId: srcKbId,
        dryRun: false,
        portableLinks: true,
      });
      expect(migrated.dryRun).toBe(false);
      expect(Number(migrated.portableLinksConverted)).toBeGreaterThanOrEqual(1);
      expect(await pageMd(api, srcKbId, "patterns/retry-backoff.md")).toContain(
        "[Target Guide](target-guide.md)",
      );

      const searchRes = await api.mcpTool("kb_search", {
        kbId: srcKbId,
        query: "uniqueMcpLegacyRetry882",
        mode: "graph",
        expandHops: 1,
      });
      expect(searchRes.expandHops).toBe(1);
      const searchHits = recs(searchRes.results);
      const promoted = searchHits.find(
        (h) => h.page === "patterns/retry-backoff.md",
      );
      expect(promoted).toBeDefined();
      expect(promoted?.trustTier).toBe("human-reviewed");
      expect(Number(promoted?.graphBoost)).toBeGreaterThan(0);
      expect(
        recs(searchRes.epistemicAlerts).some((a) => a.type === "supersedes"),
      ).toBe(true);

      const shared = await api.mcpTool("kb_share_pattern", {
        kbId: srcKbId,
        page: "patterns/retry-backoff.md",
        targetKbId: dstKbId,
      });
      expect(shared.blocked).toBe(false);
      expect(String(shared.sanitizedMarkdown)).toContain(
        "Enterprise Commercial Account",
      );
      expect(String(shared.sanitizedMarkdown)).not.toContain("AcmeCorp");

      const pulled = await api.mcpTool("kb_pull_patterns", {
        kbId: pullKbId,
        sourceKbId: dstKbId,
        prefix: "patterns/",
      });
      expect(asArray(pulled.pulled)).toEqual(["patterns/retry-backoff.md"]);
      expect(asArray(pulled.skippedDuplicates)).toHaveLength(0);
      expect(asArray(pulled.blocked)).toHaveLength(0);
    });

    test("publish and renew OKF pages with version checks, then use the same trust scope in HTTP and MCP", async () => {
      const kbId = await mkKb(owner, "Travel Policy");
      const page = "guides/hotel.md",
        older = "guides/archive.md";
      const query = "hotelallowance";
      await seed(
        owner,
        kbId,
        page,
        mdDoc(
          "Guide",
          "Hotel policy",
          "Room rate limits",
          "## Rates\n\nhotelallowance 300. [Old policy](./archive.md)",
          "draft",
        ),
      );
      await seed(
        owner,
        kbId,
        older,
        mdDoc(
          "Guide",
          "Former rates",
          "Old limits",
          "## Rates\n\nhotelallowance 200.",
          "stable",
          { stale_after: "2020-01-01" },
        ),
      );
      const verify = kb(kbId, "/pages/verify");
      const current = () => api.search(kbId, query, { trust: "current" });
      expect((await current()).results).toEqual([]);
      const digest = asRecord((await api.getPage(kbId, page)).page).versionHash;
      await api.post(verify, { page, staleAfter: "2020-03-04" }, 400);
      const failed = await api.post(
        verify,
        { page, publish: true, expectedVersionHash: "previous" },
        409,
      );
      expect(asRecord(failed.error).currentVersionHash).toBe(digest);
      const staleAfter = "2099-01-01";
      const published = await api.mcpTool("kb_verify_page", {
        kbId,
        page,
        publish: true,
        staleAfter,
        expectedVersionHash: digest,
      });
      expect(published.published).toBe(true);
      expect(await pageMd(api, kbId, page)).toContain(staleAfter);
      const trusted = { kbId, query, trust: "reviewed" };
      const results = await api.mcpTool("kb_search", trusted);
      expect(recs(results.results).map((r) => r.page)).toEqual([page]);
      const pack = await api.mcpTool("kb_context", {
        ...trusted,
        activeFiles: [older],
      });
      expect(recs(pack.matchedPages).map((m) => m.page)).toEqual([page]);
      expect(pack.neighborPages).toEqual([]);
      await api.post("/api/v1/search", { ...trusted, includeRaw: true }, 400);
      await api.post(verify, { page: older, staleAfter });
      expect(
        recs((await current()).results)
          .map((r) => r.page)
          .sort(),
      ).toEqual([older, page]);
      await seed(
        owner,
        kbId,
        page,
        (await pageMd(api, kbId, page)).replace("300", "350"),
      );
      expect(
        recs((await api.mcpTool("kb_search", trusted)).results).map(
          (r) => r.page,
        ),
      ).toEqual([older]);
    });
  },
);
