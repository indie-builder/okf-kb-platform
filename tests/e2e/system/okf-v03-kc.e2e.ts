import { afterAll, afterEach, beforeAll, describe, expect, test } from "e2e";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  FsOkfStorage,
  listWikiConceptPaths,
  renderOkfVizHtml,
  synchronizeWikiIndexes,
  validateOkfFrontmatter,
} from "../../../packages/okf-core/dist/index.js";
import { RecordComputationReceiptInputSchema } from "../../../packages/shared/dist/index.js";
import type { ServerRuntime } from "../../../apps/server/src/app.js";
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
      harness.markSharedBoots();
    });

    afterEach(() => harness.cleanupTestBoots());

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

    test(
      "Wave 3 Pillar 1: portable OKF v0.3 bundle byte fidelity, Google Catalog interop, validation, and replace cleanup",
      { timeout: 30_000 },
      async () => {
        const kbId = await mkKb(owner, "Portable OKF v0.3 Interop KB");
        const pngBase64 =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const pngBytes = new Uint8Array(Buffer.from(pngBase64, "base64"));
        const sha256Hex = (data: Uint8Array | string) =>
          createHash("sha256")
            .update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
            .digest("hex");

        const revenueConcept = mdDoc(
          "Concept",
          "Revenue Recognition Model",
          "Accrual revenue model for portable OKF bundle interop.",
          "## Formula\n\nNet revenue equals gross bookings minus refunds and chargebacks.",
        );
        const settlementConcept = mdDoc(
          "Concept",
          "Settlement Policy",
          "Clearing window and payout rules.",
          "## Schedule\n\nPayouts clear on T+1 business day.",
        );
        const untypedNote =
          "# Scratch Architecture Notes\n\nUntyped markdown must survive export without synthetic frontmatter.\n";
        const revenueSql =
          "SELECT fiscal_year, SUM(net_amount) AS net_revenue\nFROM finance.orders\nWHERE status = 'settled'\nGROUP BY fiscal_year;\n";
        const licenseText =
          "Apache License\nVersion 2.0, January 2004\nCopyright 2026 OKF Platform\n";
        const linksYaml =
          "links:\n  - from: concepts/revenue-model.md\n    to: references/computations/revenue.sql\n    relation: backed_by\n";
        const catalogYaml =
          "apiVersion: okf.catalog/v1\nkind: KnowledgeCatalog\nmetadata:\n  name: finance-interop-catalog\n  provider: google-catalog\n";
        const rootIndex = `---\nokf_version: "0.3"\ntitle: Finance Interop Catalog\ndescription: Portable OKF v0.3 root index with catalog metadata.\nx-catalog-provider: google-catalog\nx-catalog-id: gcp-cat-001\nx-okfkb-kb-id: "${kbId}"\n---\n\n# Finance Interop Catalog\n\nRoot metadata index for Google Catalog interop.\n`;

        const imported = await owner.post(kb(kbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          commitMessage: "Seed portable OKF v0.3 bundle",
          files: [
            { path: "index.md", content: rootIndex, encoding: "utf8" },
            {
              path: "concepts/revenue-model.md",
              content: revenueConcept,
              encoding: "utf8",
            },
            {
              path: "concepts/settlement-policy.md",
              content: settlementConcept,
              encoding: "utf8",
            },
            {
              path: "notes/scratch-note.md",
              content: untypedNote,
              encoding: "utf8",
            },
            {
              path: "references/computations/revenue.sql",
              content: revenueSql,
              encoding: "utf8",
            },
            {
              path: "assets/diagram.png",
              content: pngBase64,
              encoding: "base64",
            },
            { path: "LICENSE", content: licenseText, encoding: "utf8" },
            {
              path: "bundle/_links.yaml",
              content: linksYaml,
              encoding: "utf8",
            },
            { path: "catalog.yaml", content: catalogYaml, encoding: "utf8" },
          ],
        });
        expect(imported.importedFiles).toBe(9);
        expect(imported.pageCount).toBe(2);

        const expRes = await owner.go("GET", kb(kbId, "/export/okf"), 200);
        const expJson = asRecord(expRes.json);
        const headSha = String(expJson.headSha ?? "");
        expect(headSha).toMatch(/^[0-9a-f]{7,64}$/iu);
        expect(expRes.headers.get("etag")).toBe(`"okf-${headSha}"`);
        await owner.go("GET", kb(kbId, "/export/okf"), 304, undefined, {
          headers: { "If-None-Match": `"okf-${headSha}"` },
        });

        const expFiles = new Map(
          recs(expJson.files).map((f) => [String(f.path), f]),
        );
        const expectedUtf8Assets: Array<[string, string]> = [
          ["index.md", rootIndex],
          ["concepts/revenue-model.md", revenueConcept],
          ["concepts/settlement-policy.md", settlementConcept],
          ["notes/scratch-note.md", untypedNote],
          ["references/computations/revenue.sql", revenueSql],
          ["LICENSE", licenseText],
          ["bundle/_links.yaml", linksYaml],
          ["catalog.yaml", catalogYaml],
        ];
        for (const [assetPath, expectedText] of expectedUtf8Assets) {
          const entry = expFiles.get(assetPath);
          expect(entry).toBeDefined();
          expect(entry?.content).toBe(expectedText);
          expect(entry?.sha256).toBe(sha256Hex(expectedText));
          expect(entry?.sizeBytes).toBe(
            Buffer.byteLength(expectedText, "utf8"),
          );
        }
        const exportedUntyped = String(
          expFiles.get("notes/scratch-note.md")?.content ?? "",
        );
        expect(exportedUntyped.startsWith("---")).toBe(false);
        expect(String(expFiles.get("index.md")?.content ?? "")).toContain(
          "x-catalog-id: gcp-cat-001",
        );

        const exportedPng = expFiles.get("assets/diagram.png");
        expect(exportedPng).toBeDefined();
        expect(exportedPng?.encoding).toBe("base64");
        const exportedPngBytes = new Uint8Array(
          Buffer.from(String(exportedPng?.content ?? ""), "base64"),
        );
        expect(sha256Hex(exportedPngBytes)).toBe(sha256Hex(pngBytes));
        expect(exportedPng?.sha256).toBe(sha256Hex(pngBytes));
        expect(exportedPng?.sizeBytes).toBe(pngBytes.byteLength);
        expect(Buffer.compare(exportedPngBytes, pngBytes)).toBe(0);

        for (const badPath of [".okf/foo", ".kcmd/bar", "../escape.md"]) {
          await owner.post(
            kb(kbId, "/import/okf"),
            {
              mode: "merge",
              portable: true,
              files: [{ path: badPath, content: "blocked" }],
            },
            400,
          );
        }
        await owner.post(
          kb(kbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              { path: "foo", content: "file-node" },
              { path: "foo/bar.md", content: "# collision\n" },
            ],
          },
          400,
        );
        await owner.post(
          kb(kbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "assets/corrupt.bin",
                content: "not!valid!base64===",
                encoding: "base64",
              },
            ],
          },
          400,
        );

        const replaced = await owner.post(kb(kbId, "/import/okf"), {
          mode: "replace",
          portable: true,
          commitMessage: "Replace bundle keeping minimal subset",
          files: [
            {
              path: "concepts/revenue-model.md",
              content: revenueConcept,
              encoding: "utf8",
            },
            { path: "catalog.yaml", content: catalogYaml, encoding: "utf8" },
          ],
        });
        expect(replaced.mode).toBe("replace");
        expect(Number(replaced.removedFiles)).toBeGreaterThanOrEqual(6);
        expect(replaced.pageCount).toBe(1);

        const afterReplace = asRecord(await owner.get(kb(kbId, "/export/okf")));
        const remainingPaths = recs(afterReplace.files)
          .map((f) => String(f.path))
          .sort();
        expect(remainingPaths).toEqual([
          "catalog.yaml",
          "concepts/revenue-model.md",
          "index.md",
        ]);
        const remainingPages = recs((await owner.get(kb(kbId, "/pages"))).pages)
          .map((p) => String(p.path))
          .sort();
        expect(remainingPages).toEqual(["concepts/revenue-model.md"]);
      },
    );

    test(
      "Wave 3 Pillar 2: POST /bundle/push CAS, 3-way conflict-preserving CLI pull/push, dry-run immutability, and sanitized viz.html",
      { timeout: 45_000 },
      async () => {
        const kbId = await mkKb(owner, "Bundle Sync & Viz KB");
        const pngBase64 =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const pngBytes = new Uint8Array(Buffer.from(pngBase64, "base64"));
        const sha256Hex = (data: Uint8Array | string) =>
          createHash("sha256")
            .update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
            .digest("hex");
        const pngSha = sha256Hex(pngBytes);

        const xssPayload = "</script><img src=x onerror=alert(1)>";
        const alphaV1 = mdDoc(
          "Concept",
          `Alpha Sync ${xssPayload}`,
          "Primary sync target with hostile payload for viz XSS check.",
          `## Details\n\nAlpha version 1 with payload ${xssPayload}.\n`,
        );
        const betaV1 = mdDoc(
          "Concept",
          "Beta Sync",
          "Independent remote update target.",
          "## Details\n\nBeta version 1.\n",
        );
        const sharedV1 = mdDoc(
          "Concept",
          "Shared Sync Note",
          "Shared concept for equal-edit convergence check.",
          "## Details\n\nInitial version.\n",
        );
        const tempSqlV1 = "SELECT 1 AS temp_check;\n";
        const evilImportedViz =
          "<!DOCTYPE html><html><body><script>window.__EVIL_IMPORTED_VIZ__=1;</script></body></html>";

        await owner.post(kb(kbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: "concepts/alpha.md", content: alphaV1, encoding: "utf8" },
            { path: "concepts/beta.md", content: betaV1, encoding: "utf8" },
            { path: "notes/shared.md", content: sharedV1, encoding: "utf8" },
            {
              path: "references/temp.sql",
              content: tempSqlV1,
              encoding: "utf8",
            },
            {
              path: "assets/diagram.png",
              content: pngBase64,
              encoding: "base64",
            },
            { path: "viz.html", content: evilImportedViz, encoding: "utf8" },
          ],
        });

        const export0 = await owner.get(kb(kbId, "/export/okf"));
        const head0 = String(export0.headSha);
        expect(head0).toMatch(/^[0-9a-f]{7,64}$/iu);

        const dryPush = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head0,
          dryRun: true,
          upserts: [
            {
              path: "notes/dry-only.md",
              content: "# Dry Run Only\n",
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        expect(dryPush.dryRun).toBe(true);
        expect(dryPush.headSha).toBe(head0);
        expect(dryPush.previousHeadSha).toBe(head0);
        expect(dryPush.upsertedCount).toBe(1);
        const afterDryExport = await owner.get(kb(kbId, "/export/okf"));
        expect(afterDryExport.headSha).toBe(head0);
        expect(
          recs(afterDryExport.files).some(
            (f) => f.path === "notes/dry-only.md",
          ),
        ).toBe(false);

        const staleSha = "0000000000000000000000000000000000000000";
        const stalePush = await owner.post(
          kb(kbId, "/bundle/push"),
          {
            expectedHeadSha: staleSha,
            upserts: [
              {
                path: "notes/stale.md",
                content: "# Stale\n",
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          409,
        );
        const staleDetails = asRecord(asRecord(stalePush.error).details);
        expect(staleDetails.expectedHeadSha).toBe(staleSha);
        expect(staleDetails.currentHeadSha).toBe(head0);

        const pushed1 = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head0,
          commitMessage: "Server bundle push commit",
          upserts: [
            {
              path: "notes/server-added.md",
              content: mdDoc(
                "Concept",
                "Added by Server Push",
                "Concept added via POST /bundle/push.",
                "## Details\n\nAdded by server push.\n",
              ),
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const head1 = String(pushed1.headSha);
        expect(pushed1.dryRun).toBe(false);
        expect(pushed1.previousHeadSha).toBe(head0);
        expect(head1).not.toBe(head0);
        expect(pushed1.upsertedCount).toBe(1);

        const syncKey = (
          await owner.createKey({
            name: "Bundle CLI Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const workRoot = harness.tmpDir("okfkb-bundle-cli-");
        const cfgDir = path.join(workRoot, "cli-config");
        const syncDir = path.join(workRoot, "synced-bundle");
        const legacyPullDir = path.join(workRoot, "legacy-pull");
        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: cfgDir,
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: syncKey,
          NO_COLOR: "1",
        });
        const runBundleCli = (args: string[], envOverride = cliEnv) =>
          runCliAsync(args, workRoot, envOverride);

        await mkdir(path.join(syncDir, ".kcmd"), { recursive: true });
        const kcmdMarkerPath = path.join(syncDir, ".kcmd", "marker.txt");
        const kcmdMarkerContent = "preserve-kcmd-metadata-v1\n";
        await writeFile(kcmdMarkerPath, kcmdMarkerContent, "utf8");

        const pull1 = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(pull1.exitCode).toBe(0);
        const pull1Json = asRecord(JSON.parse(pull1.stdout));
        expect(pull1Json.headSha).toBe(head1);
        expect(await readFile(kcmdMarkerPath, "utf8")).toBe(kcmdMarkerContent);

        const state1 = asRecord(
          JSON.parse(
            await readFile(
              path.join(syncDir, ".okf", "sync-state.json"),
              "utf8",
            ),
          ),
        );
        expect(state1.version).toBe(1);
        expect(state1.kbId).toBe(kbId);
        expect(state1.headSha).toBe(head1);
        const syncedPngBytes = new Uint8Array(
          await readFile(path.join(syncDir, "assets", "diagram.png")),
        );
        expect(sha256Hex(syncedPngBytes)).toBe(pngSha);
        expect(Buffer.compare(syncedPngBytes, pngBytes)).toBe(0);

        const legacyPull = await runBundleCli([
          "pull",
          legacyPullDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(legacyPull.exitCode).toBe(0);
        const legacyPullJson = asRecord(JSON.parse(legacyPull.stdout));
        expect(legacyPullJson.headSha).toBe(head1);
        const legacyPngBytes = new Uint8Array(
          await readFile(path.join(legacyPullDir, "assets", "diagram.png")),
        );
        expect(sha256Hex(legacyPngBytes)).toBe(pngSha);
        expect(Buffer.compare(legacyPngBytes, pngBytes)).toBe(0);

        const localAlphaEdit = `${alphaV1}\nLocal unpushed note on alpha.\n`;
        await writeFile(
          path.join(syncDir, "concepts", "alpha.md"),
          localAlphaEdit,
          "utf8",
        );
        const betaV2 = `${betaV1}\nRemote update on beta.\n`;
        const pushBeta = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head1,
          upserts: [
            { path: "concepts/beta.md", content: betaV2, encoding: "utf8" },
          ],
          deletes: [],
        });
        const head2 = String(pushBeta.headSha);

        const pullPreserved = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(pullPreserved.exitCode).toBe(0);
        const pullPreservedJson = asRecord(JSON.parse(pullPreserved.stdout));
        expect(pullPreservedJson.headSha).toBe(head2);
        expect(asArray(pullPreservedJson.written)).toContain(
          "concepts/beta.md",
        );
        expect(asArray(pullPreservedJson.preserved)).toContain(
          "concepts/alpha.md",
        );
        expect(asArray(pullPreservedJson.conflicts)).toHaveLength(0);
        expect(
          await readFile(path.join(syncDir, "concepts", "alpha.md"), "utf8"),
        ).toBe(localAlphaEdit);
        expect(
          await readFile(path.join(syncDir, "concepts", "beta.md"), "utf8"),
        ).toBe(betaV2);

        const sharedConverged = mdDoc(
          "Concept",
          "Shared Sync Note",
          "Shared concept for equal-edit convergence check.",
          "## Details\n\nIdentical edit applied on both sides.\n",
        );
        await writeFile(
          path.join(syncDir, "notes", "shared.md"),
          sharedConverged,
          "utf8",
        );
        const pushShared = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head2,
          upserts: [
            {
              path: "notes/shared.md",
              content: sharedConverged,
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const head3 = String(pushShared.headSha);

        const pullConverged = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(pullConverged.exitCode).toBe(0);
        const pullConvergedJson = asRecord(JSON.parse(pullConverged.stdout));
        expect(pullConvergedJson.headSha).toBe(head3);
        expect(asArray(pullConvergedJson.converged)).toContain(
          "notes/shared.md",
        );
        expect(asArray(pullConvergedJson.conflicts)).toHaveLength(0);
        expect(
          await readFile(path.join(syncDir, "notes", "shared.md"), "utf8"),
        ).toBe(sharedConverged);

        const remoteAlphaV2 = `${alphaV1}\nConflicting remote edit on alpha.\n`;
        const pushAlphaConflict = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head3,
          upserts: [
            {
              path: "concepts/alpha.md",
              content: remoteAlphaV2,
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const head4 = String(pushAlphaConflict.headSha);

        const pullModifyConflict = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(pullModifyConflict.exitCode).toBe(1);
        const modifyConflictJson = asRecord(
          JSON.parse(pullModifyConflict.stdout),
        );
        expect(modifyConflictJson.headSha).toBe(head4);
        const modifyConflicts = recs(modifyConflictJson.conflicts);
        expect(
          modifyConflicts.some(
            (c) =>
              c.kind === "modify_modify" &&
              c.path === "concepts/alpha.md" &&
              c.conflictPath === ".okf/conflicts/concepts/alpha.md",
          ),
        ).toBe(true);
        expect(
          await readFile(path.join(syncDir, "concepts", "alpha.md"), "utf8"),
        ).toBe(localAlphaEdit);
        expect(
          await readFile(
            path.join(syncDir, ".okf", "conflicts", "concepts", "alpha.md"),
            "utf8",
          ),
        ).toBe(remoteAlphaV2);

        const blockedPush = await runBundleCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(blockedPush.exitCode).toBe(1);
        const blockedPushJson = asRecord(JSON.parse(blockedPush.stdout));
        expect(blockedPushJson.blocked).toBe(true);
        expect(blockedPushJson.reason).toBe("unresolved_conflicts");
        expect((await owner.get(kb(kbId, "/export/okf"))).headSha).toBe(head4);

        const mergedAlpha = `${alphaV1}\nMerged local and remote edits cleanly.\n`;
        await writeFile(
          path.join(syncDir, "concepts", "alpha.md"),
          mergedAlpha,
          "utf8",
        );
        await rm(
          path.join(syncDir, ".okf", "conflicts", "concepts", "alpha.md"),
        );

        const resolvedPush = await runBundleCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          kbId,
          "--message",
          "Push merged alpha conflict resolution",
          "--json",
        ]);
        expect(resolvedPush.exitCode).toBe(0);
        const resolvedPushJson = asRecord(JSON.parse(resolvedPush.stdout));
        const head5 = String(resolvedPushJson.headSha);
        expect(head5).not.toBe(head4);
        expect(asArray(resolvedPushJson.upsertedPaths)).toContain(
          "concepts/alpha.md",
        );

        const localModifiedTempSql = "SELECT 42 AS local_keep;\n";
        await writeFile(
          path.join(syncDir, "references", "temp.sql"),
          localModifiedTempSql,
          "utf8",
        );
        const remoteDeletePush = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head5,
          upserts: [],
          deletes: ["references/temp.sql"],
        });
        const head6 = String(remoteDeletePush.headSha);

        const pullDeleteConflict = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(pullDeleteConflict.exitCode).toBe(1);
        const deleteConflictJson = asRecord(
          JSON.parse(pullDeleteConflict.stdout),
        );
        expect(deleteConflictJson.headSha).toBe(head6);
        expect(
          recs(deleteConflictJson.conflicts).some(
            (c) =>
              c.kind === "modify_delete" &&
              c.path === "references/temp.sql" &&
              c.conflictPath === ".okf/conflicts/references/temp.sql.deleted",
          ),
        ).toBe(true);
        expect(
          await readFile(path.join(syncDir, "references", "temp.sql"), "utf8"),
        ).toBe(localModifiedTempSql);
        const deletedMarkerText = await readFile(
          path.join(
            syncDir,
            ".okf",
            "conflicts",
            "references",
            "temp.sql.deleted",
          ),
          "utf8",
        );
        expect(asRecord(JSON.parse(deletedMarkerText)).kind).toBe(
          "modify_delete",
        );

        await rm(
          path.join(
            syncDir,
            ".okf",
            "conflicts",
            "references",
            "temp.sql.deleted",
          ),
        );
        const afterDeleteResolvePush = await runBundleCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(afterDeleteResolvePush.exitCode).toBe(0);
        const head7 = String(
          asRecord(JSON.parse(afterDeleteResolvePush.stdout)).headSha,
        );

        const remoteDryTarget =
          "# Remote Dry Target\n\nShould not write on dry-run.\n";
        const pushRemoteForDry = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: head7,
          upserts: [
            {
              path: "notes/dry-pull-check.md",
              content: remoteDryTarget,
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const head8 = String(pushRemoteForDry.headSha);

        const syncStatePath = path.join(syncDir, ".okf", "sync-state.json");
        const stateBeforeDryPull = await readFile(syncStatePath, "utf8");
        const dryPull = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--dry-run",
          "--json",
        ]);
        expect(dryPull.exitCode).toBe(0);
        const dryPullJson = asRecord(JSON.parse(dryPull.stdout));
        expect(dryPullJson.dryRun).toBe(true);
        expect(dryPullJson.stateUpdated).toBe(false);
        expect(asArray(dryPullJson.written)).toContain(
          "notes/dry-pull-check.md",
        );
        expect(await readFile(syncStatePath, "utf8")).toBe(stateBeforeDryPull);
        expect(
          await Bun.file(
            path.join(syncDir, "notes", "dry-pull-check.md"),
          ).exists(),
        ).toBe(false);

        const realPullAfterDry = await runBundleCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          kbId,
          "--json",
        ]);
        expect(realPullAfterDry.exitCode).toBe(0);
        expect(asRecord(JSON.parse(realPullAfterDry.stdout)).headSha).toBe(
          head8,
        );

        await writeFile(
          path.join(syncDir, "notes", "dry-push-check.md"),
          "# Local Dry Push Check\n",
          "utf8",
        );
        const stateBeforeDryPush = await readFile(syncStatePath, "utf8");
        const cliDryPush = await runBundleCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          kbId,
          "--dry-run",
          "--json",
        ]);
        expect(cliDryPush.exitCode).toBe(0);
        const cliDryPushJson = asRecord(JSON.parse(cliDryPush.stdout));
        expect(cliDryPushJson.dryRun).toBe(true);
        expect(cliDryPushJson.stateUpdated).toBe(false);
        expect(asArray(cliDryPushJson.upsertedPaths)).toContain(
          "notes/dry-push-check.md",
        );
        expect(await readFile(syncStatePath, "utf8")).toBe(stateBeforeDryPush);
        expect((await owner.get(kb(kbId, "/export/okf"))).headSha).toBe(head8);

        const vizRes = await owner.go("GET", kb(kbId, "/export/viz"), 200);
        const disp = vizRes.headers.get("content-disposition") ?? "";
        const csp = vizRes.headers.get("content-security-policy") ?? "";
        expect(vizRes.headers.get("content-type")).toContain("text/html");
        expect(disp).toMatch(/^attachment;\s*filename=/iu);
        expect(vizRes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(csp).toContain("default-src 'none'");
        expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/]+=*'/u);
        const vizHtml = vizRes.text;
        expect(vizHtml).toContain(`content="${csp}"`);
        expect(vizHtml).not.toMatch(/https?:\/\//iu);
        expect(vizHtml).not.toContain("innerHTML");
        expect(vizHtml).not.toContain(xssPayload);
        expect(vizHtml).toContain(
          "\\u003c/script\\u003e\\u003cimg src=x onerror=alert(1)\\u003e",
        );
        expect(vizHtml).not.toContain("__EVIL_IMPORTED_VIZ__");

        const offlineEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(workRoot, "offline-cli-config"),
          OKFKB_SERVER_URL: "http://127.0.0.1:1",
          OKFKB_API_KEY: "unused-offline-key",
          NO_COLOR: "1",
        });
        const offlineViz = await runBundleCli(
          ["bundle", "viz", syncDir, "--json"],
          offlineEnv,
        );
        expect(offlineViz.exitCode).toBe(0);
        const offlineVizJson = asRecord(JSON.parse(offlineViz.stdout));
        expect(offlineVizJson.mode).toBe("offline");
        const offlineOutFile = String(offlineVizJson.outFile);
        const relFromBundle = path.relative(
          path.resolve(syncDir),
          path.resolve(offlineOutFile),
        );
        expect(relFromBundle.startsWith("..")).toBe(true);
        const offlineHtml = await readFile(offlineOutFile, "utf8");
        expect(offlineHtml).toContain("default-src 'none'");
        expect(offlineHtml).toMatch(/script-src 'sha256-[A-Za-z0-9+/]+=*'/u);
        expect(offlineHtml).not.toMatch(/https?:\/\//iu);
        expect(offlineHtml).not.toContain("innerHTML");
        expect(offlineHtml).not.toContain(xssPayload);
        expect(offlineHtml).not.toContain("__EVIL_IMPORTED_VIZ__");
      },
    );

    test(
      "Wave 3 Pillar 3: OKF v0.3 §10 Attested Computation across REST, CLI, and MCP profiles",
      { timeout: 45_000 },
      async () => {
        const kbId = await mkKb(owner, "Attested Computations KB");
        const revPage = "revenue-computation.md";
        const inlinePage = "inline-margin.md";
        const brokenPage = "broken-missing.md";
        const revSqlPath = "references/computations/revenue.sql";
        const revSqlV1 =
          "SELECT SUM(net_amount) AS revenue\nFROM finance.orders\nWHERE fiscal_year = @year\n  AND (@region IS NULL OR region = @region);\n";
        const revSqlV2 =
          "SELECT SUM(net_amount - discount_amount) AS revenue\nFROM finance.orders\nWHERE fiscal_year = @year\n  AND (@region IS NULL OR region = @region);\n";
        const inlineSqlFirst =
          "SELECT AVG(gross_margin) AS margin FROM finance.margins WHERE year = @year;";
        const inlineSqlSecond =
          "SELECT 999999 AS ignored_second_fence FROM finance.margins;";

        const makeRevenueMd = (staleAfter: string) => `---
type: Attested Computation
title: Annual Net Revenue
description: Attested BigQuery revenue aggregation by fiscal year and optional region.
status: stable
runtime: bigquery
computation: ${revSqlPath}
parameters:
  - name: year
    type: integer
    required: true
  - name: region
    type: string
executor:
  resource: warehouse://bigquery/prod
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "${staleAfter}"
verified:
  - by: human:finance-lead
    at: "2026-07-01T00:00:00Z"
---

# Annual Net Revenue

External SQL computation for net revenue.
`;

        const inlineMd = `---
type: Attested Computation
title: Inline Gross Margin
description: Inline ATX Computation heading with two fences to verify first-fence extraction.
status: stable
runtime: sql
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: warehouse://sql/prod
  receipt:
    - job_id
    - executed_sql
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
verified:
  - by: human:finance-lead
    at: "2026-07-01T00:00:00Z"
---

# Inline Gross Margin

## Computation

\`\`\`sql
${inlineSqlFirst}
\`\`\`

\`\`\`sql
${inlineSqlSecond}
\`\`\`
`;

        const brokenMd = `---
type: Attested Computation
title: Broken Missing File Computation
description: Declares missing computation file and also includes inline block that must NOT be used as fallback.
status: stable
runtime: bigquery
computation: references/computations/missing.sql
parameters:
  - name: year
    type: integer
    required: true
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Broken Missing File Computation

## Computation

\`\`\`sql
SELECT 1 AS forbidden_fallback;
\`\`\`
`;

        await owner.post(kb(kbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: revSqlPath, content: revSqlV1, encoding: "utf8" },
            {
              path: revPage,
              content: makeRevenueMd("2099-12-31"),
              encoding: "utf8",
            },
            { path: inlinePage, content: inlineMd, encoding: "utf8" },
            { path: brokenPage, content: brokenMd, encoding: "utf8" },
          ],
        });

        const editorKey = (
          await owner.createKey({
            name: "Attest Editor Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const viewerKey = (
          await owner.createKey({
            name: "Attest Viewer Key",
            role: "viewer",
            scopes: ["kb:read"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const recorderKey = (
          await owner.createKey({
            name: "Attest Recorder Key",
            role: "admin",
            scopes: ["attestation:record"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const approverKey = (
          await owner.createKey({
            name: "Attest Approver Key",
            role: "admin",
            scopes: ["kb:read", "attestation:approve"],
            allowedKbIds: [kbId],
          })
        ).secretKey;

        const editor = createClient(baseUrl, { token: editorKey });
        const viewer = createClient(baseUrl, { token: viewerKey });
        const recorder = createClient(baseUrl, { token: recorderKey });
        const approver = createClient(baseUrl, { token: approverKey });

        const listRest = await viewer.get(kb(kbId, "/computations"));
        const listed = new Map(
          recs(listRest.items).map((item) => [String(item.pagePath), item]),
        );
        expect(listed.size).toBe(3);

        const revContract = listed.get(revPage)!;
        expect(revContract.runtime).toBe("bigquery");
        expect(revContract.computationSource).toBe("file");
        expect(revContract.computationPath).toBe(revSqlPath);
        expect(revContract.definitionApproved).toBe(false);
        expect(revContract.freshness).toBe("fresh");
        expect(revContract.trustTier).toBe("human-reviewed");
        expect(asArray(revContract.issues)).toHaveLength(0);
        const revParams = recs(revContract.parameters);
        expect(revParams).toEqual([
          expect.objectContaining({
            name: "year",
            type: "integer",
            required: true,
          }),
          expect.objectContaining({
            name: "region",
            type: "string",
            required: false,
          }),
        ]);
        const initialRevDigest = String(revContract.computationDigest);
        const revContractDigest = String(revContract.contractDigest);
        expect(initialRevDigest).toBe(
          createHash("sha256").update(revSqlV1, "utf8").digest("hex"),
        );

        const lintRest = await viewer.get(kb(kbId, "/lint"));
        const lintWarnings = recs(lintRest.warnings);
        expect(
          lintWarnings.filter(
            (w) =>
              w.page === revPage && w.code === "invalid_attested_computation",
          ),
        ).toHaveLength(0);
        expect(
          lintWarnings.some(
            (w) =>
              w.page === brokenPage &&
              w.code === "invalid_attested_computation",
          ),
        ).toBe(true);

        const inlineContract = listed.get(inlinePage)!;
        expect(inlineContract.computationSource).toBe("inline");
        expect(inlineContract.computationDigest).toBe(
          createHash("sha256").update(inlineSqlFirst, "utf8").digest("hex"),
        );
        expect(asArray(inlineContract.issues)).toHaveLength(0);

        const brokenContract = listed.get(brokenPage)!;
        expect(brokenContract.computationSource).toBe("missing");
        expect(brokenContract.computationDigest).toBeUndefined();
        expect(asArray(brokenContract.issues).length).toBeGreaterThan(0);

        const validReceiptPayload = {
          runtime: "bigquery",
          jobId: "bq-job-2026-001",
          pagePath: revPage,
          contractDigest: revContractDigest,
          computationDigest: initialRevDigest,
          executedArtifact: revSqlV1,
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { revenue: 1250000 },
          jobLogUrl:
            "https://console.cloud.google.com/bigquery/jobs/bq-job-2026-001",
        };

        for (const unpriv of [editor, viewer]) {
          await unpriv.post(
            kb(kbId, "/computations/receipts"),
            validReceiptPayload,
            403,
          );
          await unpriv.post(
            kb(kbId, "/computations/approve"),
            { pagePath: revPage },
            403,
          );
        }
        await recorder.post(
          kb(kbId, "/computations/approve"),
          { pagePath: revPage },
          403,
        );
        await approver.post(
          kb(kbId, "/computations/receipts"),
          validReceiptPayload,
          403,
        );

        const rec1 = await recorder.post(
          kb(kbId, "/computations/receipts"),
          validReceiptPayload,
          200,
        );
        expect(rec1.deduplicated).toBe(false);
        const rec1Id = String(asRecord(rec1.receipt).id);
        expect(rec1Id.length).toBeGreaterThan(0);

        const recReplay = await recorder.post(
          kb(kbId, "/computations/receipts"),
          validReceiptPayload,
          200,
        );
        expect(recReplay.deduplicated).toBe(true);
        expect(asRecord(recReplay.receipt).id).toBe(rec1Id);

        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            ...validReceiptPayload,
            resultValue: { revenue: 9999999 },
          },
          409,
        );

        const workRoot = harness.tmpDir("okfkb-attest-cli-");
        const cliFor = (token: string) => {
          const env = cleanEnv({
            OKFKB_CONFIG_DIR: path.join(workRoot, "cli-cfg"),
            OKFKB_SERVER_URL: baseUrl,
            OKFKB_API_KEY: token,
            NO_COLOR: "1",
          });
          return (args: string[]) => runCliAsync(args, workRoot, env);
        };
        const viewerCli = cliFor(viewerKey);
        const recorderCli = cliFor(recorderKey);
        const approverCli = cliFor(approverKey);

        const unapprovedRest = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: revPage,
            jobId: "bq-job-2026-001",
            parameters: { year: 2026 },
            claimedResult: { revenue: 1250000 },
          },
        );
        expect(unapprovedRest.attestation).toBe("attested");
        expect(unapprovedRest.definitionApproved).toBe(false);
        expect(unapprovedRest.gateDecision).toBe("deny");
        expect(unapprovedRest.resultValue).toBeUndefined();

        const unapprovedCli = await viewerCli([
          "attest",
          "check",
          revPage,
          "--job-id",
          "bq-job-2026-001",
          "--param",
          "year=2026",
          "--claimed-result",
          '{"revenue":1250000}',
          "--kb",
          kbId,
          "--json",
        ]);
        expect(unapprovedCli.exitCode).toBe(1);
        const unapprovedCliJson = asRecord(JSON.parse(unapprovedCli.stdout));
        expect(unapprovedCliJson.attestation).toBe("attested");
        expect(unapprovedCliJson.definitionApproved).toBe(false);
        expect(unapprovedCliJson.gateDecision).toBe("deny");
        expect(unapprovedCliJson.resultValue).toBeUndefined();

        for (const profile of ["read", "agent", "full"] as const) {
          const mcpList = await viewer.mcpTool(
            "kb_list_computations",
            { kbId },
            `?profile=${profile}`,
          );
          expect(recs(mcpList.items)).toHaveLength(3);
          const mcpDeny = await viewer.mcpTool(
            "kb_attest_computation",
            {
              kbId,
              pagePath: revPage,
              jobId: "bq-job-2026-001",
              parameters: { year: 2026 },
              claimedResult: { revenue: 1250000 },
            },
            `?profile=${profile}`,
          );
          expect(mcpDeny.attestation).toBe("attested");
          expect(mcpDeny.definitionApproved).toBe(false);
          expect(mcpDeny.gateDecision).toBe("deny");
          expect(mcpDeny.resultValue).toBeUndefined();
        }

        const cliList = await viewerCli([
          "attest",
          "list",
          "--kb",
          kbId,
          "--json",
        ]);
        expect(cliList.exitCode).toBe(0);
        expect(recs(asRecord(JSON.parse(cliList.stdout)).items)).toHaveLength(
          3,
        );

        await approver.post(
          kb(kbId, "/computations/approve"),
          { pagePath: brokenPage },
          400,
        );
        const brokenVerdict = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: brokenPage,
            jobId: "bq-job-broken-001",
            parameters: { year: 2026 },
          },
        );
        expect(brokenVerdict.attestation).toBe("failed");
        expect(brokenVerdict.gateDecision).toBe("deny");
        expect(brokenVerdict.resultValue).toBeUndefined();

        const approvalRest = await approver.post(
          kb(kbId, "/computations/approve"),
          { pagePath: revPage, note: "Approved fiscal 2026 revenue SQL" },
        );
        expect(approvalRest.pagePath).toBe(revPage);
        expect(approvalRest.computationDigest).toBe(initialRevDigest);

        const allowRest = await viewer.post(kb(kbId, "/computations/attest"), {
          pagePath: revPage,
          jobId: "bq-job-2026-001",
          parameters: { year: 2026 },
          claimedResult: { revenue: 1250000 },
        });
        expect(allowRest.attestation).toBe("attested");
        expect(allowRest.definitionApproved).toBe(true);
        expect(allowRest.freshness).toBe("fresh");
        expect(allowRest.gateDecision).toBe("allow");
        expect(allowRest.resultValue).toEqual({ revenue: 1250000 });

        const allowCli = await viewerCli([
          "attest",
          "check",
          revPage,
          "--job-id",
          "bq-job-2026-001",
          "--param",
          "year=2026",
          "--claimed-result",
          '{"revenue":1250000}',
          "--kb",
          kbId,
          "--json",
        ]);
        expect(allowCli.exitCode).toBe(0);
        const allowCliJson = asRecord(JSON.parse(allowCli.stdout));
        expect(allowCliJson.attestation).toBe("attested");
        expect(allowCliJson.definitionApproved).toBe(true);
        expect(allowCliJson.freshness).toBe("fresh");
        expect(allowCliJson.gateDecision).toBe("allow");
        expect(allowCliJson.resultValue).toEqual({ revenue: 1250000 });

        for (const profile of ["read", "agent", "full"] as const) {
          const mcpAllow = await viewer.mcpTool(
            "kb_attest_computation",
            {
              kbId,
              pagePath: revPage,
              jobId: "bq-job-2026-001",
              parameters: { year: 2026 },
              claimedResult: { revenue: 1250000 },
            },
            `?profile=${profile}`,
          );
          expect(mcpAllow.attestation).toBe("attested");
          expect(mcpAllow.definitionApproved).toBe(true);
          expect(mcpAllow.freshness).toBe("fresh");
          expect(mcpAllow.gateDecision).toBe("allow");
          expect(mcpAllow.resultValue).toEqual({ revenue: 1250000 });
        }

        const inlineSqlFile = path.join(workRoot, "inline.sql");
        await writeFile(inlineSqlFile, inlineSqlFirst, "utf8");
        const cliRecordInline = await recorderCli([
          "attest",
          "record-receipt",
          "--runtime",
          "sql",
          "--job-id",
          "sql-inline-001",
          "--page",
          inlinePage,
          "--contract-digest",
          String(inlineContract.contractDigest),
          "--computation-digest",
          String(inlineContract.computationDigest),
          "--artifact",
          `@${inlineSqlFile}`,
          "--params-json",
          '{"year":2026}',
          "--result-json",
          '{"margin":0.42}',
          "--kb",
          kbId,
          "--json",
        ]);
        expect(cliRecordInline.exitCode).toBe(0);
        const cliApproveInline = await approverCli([
          "attest",
          "approve",
          inlinePage,
          "--note",
          "Approve inline margin query",
          "--kb",
          kbId,
          "--json",
        ]);
        expect(cliApproveInline.exitCode).toBe(0);
        const cliCheckInline = await viewerCli([
          "attest",
          "check",
          inlinePage,
          "--job-id",
          "sql-inline-001",
          "--param",
          "year=2026",
          "--claimed-result",
          '{"margin":0.42}',
          "--kb",
          kbId,
          "--json",
        ]);
        expect(cliCheckInline.exitCode).toBe(0);
        const cliCheckInlineJson = asRecord(JSON.parse(cliCheckInline.stdout));
        expect(cliCheckInlineJson.gateDecision).toBe("allow");
        expect(cliCheckInlineJson.resultValue).toEqual({ margin: 0.42 });

        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            runtime: "bigquery",
            jobId: "bq-job-tampered-sql",
            pagePath: revPage,
            contractDigest: revContractDigest,
            computationDigest: initialRevDigest,
            executedArtifact:
              "SELECT SUM(gross_amount) AS revenue FROM finance.orders WHERE fiscal_year = @year;",
            boundParameters: { year: 2026 },
            status: "succeeded",
            resultValue: { revenue: 1250000 },
          },
          200,
        );

        const failVectors: Array<Rec> = [
          {
            pagePath: revPage,
            jobId: "bq-job-tampered-sql",
            parameters: { year: 2026 },
          },
          {
            pagePath: revPage,
            jobId: "bq-job-2026-001",
            parameters: { year: 2025 },
          },
          {
            pagePath: revPage,
            jobId: "bq-job-2026-001",
            parameters: { year: 2026 },
            claimedResult: { revenue: 888888 },
          },
          {
            pagePath: revPage,
            jobId: "bq-job-2026-001",
            parameters: { year: 2026, extraUndeclared: "nope" },
          },
          {
            pagePath: revPage,
            jobId: "bq-job-2026-001",
            parameters: { year: "2026" },
          },
        ];
        for (const payload of failVectors) {
          const verdict = await viewer.post(
            kb(kbId, "/computations/attest"),
            payload,
          );
          expect(verdict.attestation).toBe("failed");
          expect(verdict.gateDecision).toBe("deny");
          expect(verdict.resultValue).toBeUndefined();
          expect(asArray(verdict.reasons).length).toBeGreaterThan(0);
        }

        const headBeforeSqlEdit = String(
          (await owner.get(kb(kbId, "/export/okf"))).headSha,
        );
        await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: headBeforeSqlEdit,
          commitMessage:
            "Update SQL artifact without editing Markdown frontmatter",
          upserts: [{ path: revSqlPath, content: revSqlV2, encoding: "utf8" }],
          deletes: [],
        });

        const afterSqlUpdateList = recs(
          (await viewer.get(kb(kbId, "/computations"))).items,
        ).find((item) => item.pagePath === revPage)!;
        const revV2Digest = String(afterSqlUpdateList.computationDigest);
        const revV2ContractDigest = String(afterSqlUpdateList.contractDigest);
        expect(revV2Digest).not.toBe(initialRevDigest);
        expect(revV2Digest).toBe(
          createHash("sha256").update(revSqlV2, "utf8").digest("hex"),
        );
        expect(afterSqlUpdateList.definitionApproved).toBe(false);

        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            runtime: "bigquery",
            jobId: "bq-job-2026-v2",
            pagePath: revPage,
            contractDigest: revV2ContractDigest,
            computationDigest: revV2Digest,
            executedArtifact: revSqlV2,
            boundParameters: { year: 2026 },
            status: "succeeded",
            resultValue: { revenue: 1180000 },
          },
          200,
        );

        const afterSqlUpdateVerdict = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: revPage,
            jobId: "bq-job-2026-v2",
            parameters: { year: 2026 },
            claimedResult: { revenue: 1180000 },
          },
        );
        expect(afterSqlUpdateVerdict.attestation).toBe("attested");
        expect(afterSqlUpdateVerdict.definitionApproved).toBe(false);
        expect(afterSqlUpdateVerdict.gateDecision).toBe("deny");
        expect(afterSqlUpdateVerdict.resultValue).toBeUndefined();

        const headBeforeStale = String(
          (await owner.get(kb(kbId, "/export/okf"))).headSha,
        );
        await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: headBeforeStale,
          commitMessage: "Mark revenue computation stale_after in past",
          upserts: [
            {
              path: revPage,
              content: makeRevenueMd("2020-01-01"),
              encoding: "utf8",
            },
          ],
          deletes: [],
        });

        const staleApproval = await approver.post(
          kb(kbId, "/computations/approve"),
          {
            pagePath: revPage,
            note: "Approve stale definition for warn_stale gate check",
          },
        );
        const staleContractDigest = String(staleApproval.contractDigest);
        const staleComputationDigest = String(staleApproval.computationDigest);
        expect(staleContractDigest).not.toBe(revV2ContractDigest);
        expect(staleComputationDigest).toBe(revV2Digest);

        const oldContractReceiptMismatch = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: revPage,
            jobId: "bq-job-2026-v2",
            parameters: { year: 2026 },
            claimedResult: { revenue: 1180000 },
          },
        );
        expect(oldContractReceiptMismatch.attestation).toBe("failed");
        expect(oldContractReceiptMismatch.gateDecision).toBe("deny");
        expect(oldContractReceiptMismatch.resultValue).toBeUndefined();

        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            runtime: "bigquery",
            jobId: "bq-job-2026-v2-stale",
            pagePath: revPage,
            contractDigest: staleContractDigest,
            computationDigest: staleComputationDigest,
            executedArtifact: revSqlV2,
            boundParameters: { year: 2026 },
            status: "succeeded",
            resultValue: { revenue: 1180000 },
          },
          200,
        );

        const warnStaleRest = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: revPage,
            jobId: "bq-job-2026-v2-stale",
            parameters: { year: 2026 },
            claimedResult: { revenue: 1180000 },
          },
        );
        expect(warnStaleRest.attestation).toBe("attested");
        expect(warnStaleRest.definitionApproved).toBe(true);
        expect(warnStaleRest.freshness).toBe("stale");
        expect(warnStaleRest.gateDecision).toBe("warn_stale");
        expect(warnStaleRest.resultValue).toEqual({ revenue: 1180000 });

        const warnStaleCli = await viewerCli([
          "attest",
          "check",
          revPage,
          "--job-id",
          "bq-job-2026-v2-stale",
          "--param",
          "year=2026",
          "--claimed-result",
          '{"revenue":1180000}',
          "--kb",
          kbId,
          "--json",
        ]);
        expect(warnStaleCli.exitCode).toBe(0);
        const warnStaleCliJson = asRecord(JSON.parse(warnStaleCli.stdout));
        expect(warnStaleCliJson.gateDecision).toBe("warn_stale");
        expect(warnStaleCliJson.freshness).toBe("stale");
        expect(warnStaleCliJson.resultValue).toEqual({ revenue: 1180000 });

        const warnStaleMcp = await viewer.mcpTool(
          "kb_attest_computation",
          {
            kbId,
            pagePath: revPage,
            jobId: "bq-job-2026-v2-stale",
            parameters: { year: 2026 },
            claimedResult: { revenue: 1180000 },
          },
          "?profile=read",
        );
        expect(warnStaleMcp.attestation).toBe("attested");
        expect(warnStaleMcp.definitionApproved).toBe(true);
        expect(warnStaleMcp.freshness).toBe("stale");
        expect(warnStaleMcp.gateDecision).toBe("warn_stale");
        expect(warnStaleMcp.resultValue).toEqual({ revenue: 1180000 });
      },
    );

    test(
      "Wave 3 Round 1 regressions (attestation): SQL line comments, local attester/executor approval invalidation, anti-replay receipts, and REST lint",
      { timeout: 45_000 },
      async () => {
        const kbId = await mkKb(owner, "Wave 3 R1 Attestation Regressions");
        const commentPage = "sql-comment-comp.md";
        const commentSql = "SELECT 1 -- note\n + 1";
        const localResPage = "local-resource-comp.md";
        const localSqlPath = "references/computations/local-metric.sql";
        const localExecPath = "references/executors/bq-exec.yaml";
        const localAttesterPath = "references/attesters/bq-attester.yaml";
        const localSql =
          "SELECT COUNT(*) AS total FROM finance.events WHERE year = @year;\n";
        const sharedSqlPath = "references/computations/shared.sql";
        const sharedSql =
          "SELECT SUM(amount) AS metric FROM finance.ledger WHERE year = @year;\n";
        const contractAPage = "contract-a.md";
        const contractBPage = "contract-b.md";
        const missingCompPage = "missing-ref-comp.md";

        const commentMd = `---
type: Attested Computation
title: SQL Line Comment Sensitivity
description: Verifies SQL line comments preserve newline boundaries during canonicalization.
status: stable
runtime: sql
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: warehouse://sql/prod
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# SQL Line Comment Sensitivity

## Computation

\`\`\`sql
${commentSql}
\`\`\`
`;

        const localResMd = `---
type: Attested Computation
title: Local Bundle Attester Computation
description: References local bundle executor and attester files for approval digest binding.
status: stable
runtime: bigquery
computation: ${localSqlPath}
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: ${localExecPath}
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: ${localAttesterPath}
stale_after: "2099-12-31"
---

# Local Bundle Attester Computation
`;

        const makeSharedContractMd = (title: string) => `---
type: Attested Computation
title: ${title}
description: Shared SQL artifact contract for anti-replay testing.
status: stable
runtime: bigquery
computation: ${sharedSqlPath}
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: warehouse://bigquery/prod
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# ${title}
`;

        const missingRefMd = `---
type: Attested Computation
title: Missing External SQL Computation
description: References non-existent SQL file to confirm REST lint catches missing computation files.
status: stable
runtime: bigquery
computation: references/computations/nonexistent.sql
parameters:
  - name: year
    type: integer
    required: true
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Missing External SQL Computation
`;

        await owner.post(kb(kbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: commentPage, content: commentMd, encoding: "utf8" },
            { path: localSqlPath, content: localSql, encoding: "utf8" },
            { path: localResPage, content: localResMd, encoding: "utf8" },
            { path: sharedSqlPath, content: sharedSql, encoding: "utf8" },
            {
              path: contractAPage,
              content: makeSharedContractMd("Shared Contract A"),
              encoding: "utf8",
            },
            {
              path: contractBPage,
              content: makeSharedContractMd("Shared Contract B"),
              encoding: "utf8",
            },
            { path: missingCompPage, content: missingRefMd, encoding: "utf8" },
          ],
        });

        const viewerKey = (
          await owner.createKey({
            name: "R1 Attest Viewer",
            role: "viewer",
            scopes: ["kb:read"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const recorderKey = (
          await owner.createKey({
            name: "R1 Attest Recorder",
            role: "admin",
            scopes: ["attestation:record"],
            allowedKbIds: [kbId],
          })
        ).secretKey;
        const approverKey = (
          await owner.createKey({
            name: "R1 Attest Approver",
            role: "admin",
            scopes: ["kb:read", "attestation:approve"],
            allowedKbIds: [kbId],
          })
        ).secretKey;

        const viewer = createClient(baseUrl, { token: viewerKey });
        const recorder = createClient(baseUrl, { token: recorderKey });
        const approver = createClient(baseUrl, { token: approverKey });

        const fetchContracts = async () =>
          new Map(
            recs((await viewer.get(kb(kbId, "/computations"))).items).map(
              (item) => [String(item.pagePath), item],
            ),
          );

        const initialContracts = await fetchContracts();
        const commentContract = initialContracts.get(commentPage)!;
        await approver.post(kb(kbId, "/computations/approve"), {
          pagePath: commentPage,
        });

        await recorder.post(kb(kbId, "/computations/receipts"), {
          runtime: "sql",
          jobId: "sql-comment-collapsed",
          pagePath: commentPage,
          contractDigest: String(commentContract.contractDigest),
          computationDigest: String(commentContract.computationDigest),
          executedArtifact: "SELECT 1 -- note + 1",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { sum: 1 },
        });
        const collapsedCommentVerdict = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: commentPage,
            jobId: "sql-comment-collapsed",
            parameters: { year: 2026 },
            claimedResult: { sum: 1 },
          },
        );
        expect(collapsedCommentVerdict.attestation).toBe("failed");
        expect(collapsedCommentVerdict.gateDecision).toBe("deny");
        expect(collapsedCommentVerdict.resultValue).toBeUndefined();

        await recorder.post(kb(kbId, "/computations/receipts"), {
          runtime: "sql",
          jobId: "sql-comment-valid",
          pagePath: commentPage,
          contractDigest: String(commentContract.contractDigest),
          computationDigest: String(commentContract.computationDigest),
          executedArtifact: "SELECT   1   -- note\r\n   +   1",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { sum: 2 },
        });
        const validCommentVerdict = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: commentPage,
            jobId: "sql-comment-valid",
            parameters: { year: 2026 },
            claimedResult: { sum: 2 },
          },
        );
        expect(validCommentVerdict.attestation).toBe("attested");
        expect(validCommentVerdict.gateDecision).toBe("allow");
        expect(validCommentVerdict.resultValue).toEqual({ sum: 2 });

        await approver.post(
          kb(kbId, "/computations/approve"),
          { pagePath: localResPage },
          400,
        );
        const missingLocalResVerdict = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: localResPage,
            jobId: "local-res-missing",
            parameters: { year: 2026 },
          },
        );
        expect(missingLocalResVerdict.attestation).toBe("failed");
        expect(missingLocalResVerdict.gateDecision).toBe("deny");

        const headForExec = String(
          (await owner.get(kb(kbId, "/export/okf"))).headSha,
        );
        const pushExecOnly = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: headForExec,
          upserts: [
            {
              path: localExecPath,
              content: "kind: Executor\nversion: 1\n",
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        await approver.post(
          kb(kbId, "/computations/approve"),
          { pagePath: localResPage },
          400,
        );

        const pushAttesterV1 = await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: String(pushExecOnly.headSha),
          upserts: [
            {
              path: localAttesterPath,
              content: "kind: Attester\nversion: 1\npolicy: strict\n",
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const localContractsV1 = await fetchContracts();
        const localV1 = localContractsV1.get(localResPage)!;
        const localContractDigestV1 = String(localV1.contractDigest);
        const localCompDigest = String(localV1.computationDigest);

        const localApproval = await approver.post(
          kb(kbId, "/computations/approve"),
          { pagePath: localResPage, note: "Approve with local bundle files" },
        );
        expect(localApproval.contractDigest).toBe(localContractDigestV1);

        await recorder.post(kb(kbId, "/computations/receipts"), {
          runtime: "bigquery",
          jobId: "local-res-job-v1",
          pagePath: localResPage,
          contractDigest: localContractDigestV1,
          computationDigest: localCompDigest,
          executedArtifact: localSql,
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { total: 42 },
        });
        const localAllowV1 = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: localResPage,
            jobId: "local-res-job-v1",
            parameters: { year: 2026 },
            claimedResult: { total: 42 },
          },
        );
        expect(localAllowV1.attestation).toBe("attested");
        expect(localAllowV1.definitionApproved).toBe(true);
        expect(localAllowV1.gateDecision).toBe("allow");
        expect(localAllowV1.resultValue).toEqual({ total: 42 });

        await owner.post(kb(kbId, "/bundle/push"), {
          expectedHeadSha: String(pushAttesterV1.headSha),
          commitMessage: "Modify only local attester.resource file",
          upserts: [
            {
              path: localAttesterPath,
              content: "kind: Attester\nversion: 2\npolicy: tampered\n",
              encoding: "utf8",
            },
          ],
          deletes: [],
        });

        const localContractsV2 = await fetchContracts();
        const localV2 = localContractsV2.get(localResPage)!;
        const localContractDigestV2 = String(localV2.contractDigest);
        expect(localContractDigestV2).not.toBe(localContractDigestV1);
        expect(localV2.computationDigest).toBe(localCompDigest);
        expect(localV2.definitionApproved).toBe(false);

        await recorder.post(kb(kbId, "/computations/receipts"), {
          runtime: "bigquery",
          jobId: "local-res-job-v2",
          pagePath: localResPage,
          contractDigest: localContractDigestV2,
          computationDigest: localCompDigest,
          executedArtifact: localSql,
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { total: 42 },
        });
        const localDeniedV2 = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: localResPage,
            jobId: "local-res-job-v2",
            parameters: { year: 2026 },
            claimedResult: { total: 42 },
          },
        );
        expect(localDeniedV2.attestation).toBe("attested");
        expect(localDeniedV2.definitionApproved).toBe(false);
        expect(localDeniedV2.gateDecision).toBe("deny");
        expect(localDeniedV2.resultValue).toBeUndefined();

        const localOldReceiptDenied = await viewer.post(
          kb(kbId, "/computations/attest"),
          {
            pagePath: localResPage,
            jobId: "local-res-job-v1",
            parameters: { year: 2026 },
            claimedResult: { total: 42 },
          },
        );
        expect(localOldReceiptDenied.attestation).toBe("failed");
        expect(localOldReceiptDenied.definitionApproved).toBe(false);
        expect(localOldReceiptDenied.gateDecision).toBe("deny");
        expect(localOldReceiptDenied.resultValue).toBeUndefined();

        const contractA = localContractsV2.get(contractAPage)!;
        const contractB = localContractsV2.get(contractBPage)!;
        expect(contractA.computationDigest).toBe(contractB.computationDigest);
        expect(contractA.contractDigest).not.toBe(contractB.contractDigest);

        const baseMissingPayload = {
          runtime: "bigquery",
          executedArtifact: sharedSql,
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { metric: 100 },
        };
        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            ...baseMissingPayload,
            jobId: "missing-page-path",
            contractDigest: String(contractA.contractDigest),
            computationDigest: String(contractA.computationDigest),
          },
          400,
        );
        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            ...baseMissingPayload,
            jobId: "missing-contract-digest",
            pagePath: contractAPage,
            computationDigest: String(contractA.computationDigest),
          },
          400,
        );
        await recorder.post(
          kb(kbId, "/computations/receipts"),
          {
            ...baseMissingPayload,
            jobId: "missing-comp-digest",
            pagePath: contractAPage,
            contractDigest: String(contractA.contractDigest),
          },
          400,
        );

        const cliDir = harness.tmpDir("okfkb-r1-attest-cli-");
        const recorderCliRes = await runCliAsync(
          [
            "attest",
            "record-receipt",
            "--runtime",
            "bigquery",
            "--job-id",
            "cli-missing-digests",
            "--page",
            contractAPage,
            "--artifact",
            sharedSql,
            "--params-json",
            '{"year":2026}',
            "--result-json",
            '{"metric":100}',
            "--kb",
            kbId,
            "--json",
          ],
          cliDir,
          cleanEnv({
            OKFKB_CONFIG_DIR: path.join(cliDir, "cfg"),
            OKFKB_SERVER_URL: baseUrl,
            OKFKB_API_KEY: recorderKey,
            NO_COLOR: "1",
          }),
        );
        expect(recorderCliRes.exitCode).not.toBe(0);

        await approver.post(kb(kbId, "/computations/approve"), {
          pagePath: contractAPage,
        });
        await approver.post(kb(kbId, "/computations/approve"), {
          pagePath: contractBPage,
        });

        await recorder.post(kb(kbId, "/computations/receipts"), {
          runtime: "bigquery",
          jobId: "bq-replay-a-001",
          pagePath: contractAPage,
          contractDigest: String(contractA.contractDigest),
          computationDigest: String(contractA.computationDigest),
          executedArtifact: sharedSql,
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { metric: 100 },
        });

        const attestA = await viewer.post(kb(kbId, "/computations/attest"), {
          pagePath: contractAPage,
          jobId: "bq-replay-a-001",
          parameters: { year: 2026 },
          claimedResult: { metric: 100 },
        });
        expect(attestA.attestation).toBe("attested");
        expect(attestA.definitionApproved).toBe(true);
        expect(attestA.gateDecision).toBe("allow");
        expect(attestA.resultValue).toEqual({ metric: 100 });

        const replayOnB = await viewer.post(kb(kbId, "/computations/attest"), {
          pagePath: contractBPage,
          jobId: "bq-replay-a-001",
          parameters: { year: 2026 },
          claimedResult: { metric: 100 },
        });
        expect(replayOnB.attestation).toBe("failed");
        expect(replayOnB.definitionApproved).toBe(true);
        expect(replayOnB.gateDecision).toBe("deny");
        expect(replayOnB.resultValue).toBeUndefined();
        expect(asArray(replayOnB.reasons).length).toBeGreaterThan(0);

        const lintWarnings = recs(
          (await viewer.get(kb(kbId, "/lint"))).warnings,
        );
        for (const validPage of [localResPage, contractAPage, contractBPage]) {
          expect(
            lintWarnings.filter(
              (w) =>
                w.page === validPage &&
                w.code === "invalid_attested_computation",
            ),
          ).toHaveLength(0);
        }
        expect(
          lintWarnings.some(
            (w) =>
              w.page === missingCompPage &&
              w.code === "invalid_attested_computation",
          ),
        ).toBe(true);
      },
    );

    test(
      "Wave 3 Round 1 regressions (storage & bundle): runBatch drafts, serverUrl binding, conflict revert baseline, replace semantics, protected stable pages, untyped Markdown, 16 MiB cap, and file/dir transitions",
      { timeout: 60_000 },
      async () => {
        const batchKbId = await mkKb(owner, "Wave 3 R1 RunBatch Drafts");
        const basePage = "concepts/base.md";
        const basePageMd = mdDoc(
          "Concept",
          "Batch Base Concept",
          "Committed concept preserved across failing runBatch.",
          "## Details\n\nOriginal committed content.",
        );
        await seed(owner, batchKbId, basePage, basePageMd);
        const st = runtime.kbService.storageManager.getKbStorage(batchKbId);
        const headBeforeBatch = await st.getHeadSha();
        const unrelatedDraftRel = "drafts/unrelated-draft.md";
        const unrelatedDraftAbs = path.join(st.rootDir, unrelatedDraftRel);
        const unrelatedDraftContent =
          "# Uncommitted Draft\n\nMust survive failed and succeeded batches without staging.\n";
        await mkdir(path.dirname(unrelatedDraftAbs), { recursive: true });
        await writeFile(unrelatedDraftAbs, unrelatedDraftContent, "utf8");

        const failingBatchErr = await st
          .runBatch("Failing batch rollback check", async (fs) => {
            await fs.write(basePage, `${basePageMd}\nTemporary failed edit.\n`);
            await fs.write(
              "nested-batch/rollback.md",
              "# Should be rolled back\n",
            );
            throw new Error("simulated batch failure");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(failingBatchErr instanceof Error).toBe(true);
        expect(String(failingBatchErr)).toContain("simulated batch failure");
        expect(await readFile(path.join(st.rootDir, basePage), "utf8")).toBe(
          basePageMd,
        );
        expect(
          await Bun.file(
            path.join(st.rootDir, "nested-batch", "rollback.md"),
          ).exists(),
        ).toBe(false);
        expect(await readFile(unrelatedDraftAbs, "utf8")).toBe(
          unrelatedDraftContent,
        );
        expect(await st.getHeadSha()).toBe(headBeforeBatch);

        const committedOnlyPage = "concepts/batch-committed.md";
        const committedOnlyMd = mdDoc(
          "Concept",
          "Batch Committed Concept",
          "Only this touched file should be staged and committed.",
          "## Details\n\nCommitted by succeeding batch.",
        );
        const okBatch = await st.runBatch(
          "Succeeding batch commit check",
          async (fs) => {
            await fs.write(committedOnlyPage, committedOnlyMd);
          },
        );
        expect(String(okBatch.revision?.sha ?? "")).toMatch(
          /^[0-9a-f]{7,64}$/iu,
        );
        expect(okBatch.revision?.sha).not.toBe(headBeforeBatch);
        const committedPaths = (await st.listCommittedTreeFiles()).files.map(
          (f) => f.path,
        );
        expect(committedPaths).toContain(committedOnlyPage);
        expect(committedPaths).not.toContain(unrelatedDraftRel);
        expect(await readFile(unrelatedDraftAbs, "utf8")).toBe(
          unrelatedDraftContent,
        );
        const gitStatus = Bun.spawnSync(["git", "status", "--porcelain"], {
          cwd: st.rootDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(gitStatus.exitCode).toBe(0);
        expect(new TextDecoder().decode(gitStatus.stdout)).toContain(
          "?? drafts/",
        );

        const syncKbId = await mkKb(owner, "Wave 3 R1 Bundle CLI Sync");
        const typedConceptMd = mdDoc(
          "Concept",
          "Typed Sync Concept",
          "Valid OKF concept alongside untyped README.",
          "## Summary\n\nTyped concept body.",
        );
        const untypedReadme =
          "# Repository Readme\n\nPlain untyped Markdown without frontmatter.\n";
        const revertBaseA = "# Conflict Base A\n\nVersion A content.\n";
        const revertLocalB = "# Conflict Local B\n\nVersion B content.\n";
        const revertRemoteC = "# Conflict Remote C\n\nVersion C content.\n";

        await owner.post(kb(syncKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/typed.md",
              content: typedConceptMd,
              encoding: "utf8",
            },
            { path: "README.md", content: untypedReadme, encoding: "utf8" },
            { path: "docs/revert.md", content: revertBaseA, encoding: "utf8" },
            { path: "notes", content: "file-notes-v1\n", encoding: "utf8" },
          ],
        });

        const syncKey = (
          await owner.createKey({
            name: "Wave 3 R1 Bundle Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [syncKbId],
          })
        ).secretKey;
        const workRoot = harness.tmpDir("okfkb-r1-bundle-cli-");
        const syncDir = path.join(workRoot, "sync");
        const pullDir = path.join(workRoot, "legacy-pull");
        const cliEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(workRoot, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: syncKey,
          NO_COLOR: "1",
        });
        const runCli = (args: string[]) => runCliAsync(args, workRoot, cliEnv);

        const initialPull = await runCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(initialPull.exitCode).toBe(0);
        const headA = String(asRecord(JSON.parse(initialPull.stdout)).headSha);

        const syncStatePath = path.join(syncDir, ".okf", "sync-state.json");
        const savedSyncStateRaw = await readFile(syncStatePath, "utf8");
        const savedSyncState = asRecord(JSON.parse(savedSyncStateRaw));
        expect(savedSyncState.serverUrl).toBe(baseUrl.replace(/\/+$/u, ""));

        await writeFile(
          syncStatePath,
          `${JSON.stringify({ ...savedSyncState, serverUrl: "http://127.0.0.1:65530" }, null, 2)}\n`,
          "utf8",
        );
        const badServerPull = await runCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(badServerPull.exitCode).not.toBe(0);
        expect(`${badServerPull.stdout}${badServerPull.stderr}`).toContain(
          "Sync state server mismatch",
        );
        const badServerPush = await runCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(badServerPush.exitCode).not.toBe(0);
        expect(`${badServerPush.stdout}${badServerPush.stderr}`).toContain(
          "Sync state server mismatch",
        );
        await writeFile(syncStatePath, savedSyncStateRaw, "utf8");

        await writeFile(
          path.join(syncDir, "docs", "revert.md"),
          revertLocalB,
          "utf8",
        );
        const pushRemoteC = await owner.post(kb(syncKbId, "/bundle/push"), {
          expectedHeadSha: headA,
          upserts: [
            {
              path: "docs/revert.md",
              content: revertRemoteC,
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const headC = String(pushRemoteC.headSha);

        const conflictPull = await runCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(conflictPull.exitCode).toBe(1);
        const revertSidecar = path.join(
          syncDir,
          ".okf",
          "conflicts",
          "docs",
          "revert.md",
        );
        expect(await readFile(revertSidecar, "utf8")).toBe(revertRemoteC);

        await writeFile(
          path.join(syncDir, "docs", "revert.md"),
          revertBaseA,
          "utf8",
        );
        await rm(revertSidecar);

        const revertPush = await runCli([
          "bundle",
          "push",
          syncDir,
          "--kb",
          syncKbId,
          "--message",
          "Resolve conflict back to base A",
          "--json",
        ]);
        expect(revertPush.exitCode).toBe(0);
        const revertPushJson = asRecord(JSON.parse(revertPush.stdout));
        const headAfterRevert = String(revertPushJson.headSha);
        expect(headAfterRevert).not.toBe(headC);
        expect(asArray(revertPushJson.upsertedPaths)).toContain(
          "docs/revert.md",
        );
        const remoteAfterRevert = new Map(
          recs((await owner.get(kb(syncKbId, "/export/okf"))).files).map(
            (f) => [String(f.path), String(f.content)],
          ),
        );
        expect(remoteAfterRevert.get("docs/revert.md")).toBe(revertBaseA);

        const toDirPush = await owner.post(kb(syncKbId, "/bundle/push"), {
          expectedHeadSha: headAfterRevert,
          upserts: [
            {
              path: "notes/child.sql",
              content: "SELECT 1 AS child;\n",
              encoding: "utf8",
            },
          ],
          deletes: ["notes"],
        });
        const pullToDir = await runCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(pullToDir.exitCode).toBe(0);
        const pullToDirJson = asRecord(JSON.parse(pullToDir.stdout));
        expect(asArray(pullToDirJson.deleted)).toContain("notes");
        expect(asArray(pullToDirJson.written)).toContain("notes/child.sql");
        expect(asArray(pullToDirJson.conflicts)).toHaveLength(0);
        expect(
          await readFile(path.join(syncDir, "notes", "child.sql"), "utf8"),
        ).toBe("SELECT 1 AS child;\n");

        await owner.post(kb(syncKbId, "/bundle/push"), {
          expectedHeadSha: String(toDirPush.headSha),
          upserts: [
            { path: "notes", content: "file-notes-v2\n", encoding: "utf8" },
          ],
          deletes: ["notes/child.sql"],
        });
        const pullToFile = await runCli([
          "bundle",
          "pull",
          syncDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(pullToFile.exitCode).toBe(0);
        const pullToFileJson = asRecord(JSON.parse(pullToFile.stdout));
        expect(asArray(pullToFileJson.deleted)).toContain("notes/child.sql");
        expect(asArray(pullToFileJson.written)).toContain("notes");
        expect(asArray(pullToFileJson.conflicts)).toHaveLength(0);
        expect(await readFile(path.join(syncDir, "notes"), "utf8")).toBe(
          "file-notes-v2\n",
        );

        const untypedPull = await runCli([
          "pull",
          pullDir,
          "--kb",
          syncKbId,
          "--json",
        ]);
        expect(untypedPull.exitCode).toBe(0);
        const untypedPullJson = asRecord(JSON.parse(untypedPull.stdout));
        expect(untypedPullJson.valid).toBe(true);
        expect(asArray(untypedPullJson.failures)).toHaveLength(0);
        expect(untypedPullJson.conceptPagesValidated).toBe(1);
        expect(await readFile(path.join(pullDir, "README.md"), "utf8")).toBe(
          untypedReadme,
        );

        const pullFs = new FsOkfStorage(pullDir);
        const conceptPaths = await listWikiConceptPaths(pullFs);
        expect(conceptPaths).toEqual(["/concepts/typed.md"]);
        await synchronizeWikiIndexes(pullFs);
        const readmeAfterSync = await readFile(
          path.join(pullDir, "README.md"),
          "utf8",
        );
        expect(readmeAfterSync).toBe(untypedReadme);
        expect(readmeAfterSync.startsWith("---")).toBe(false);
        const rootIdxAfterSync = await readFile(
          path.join(pullDir, "index.md"),
          "utf8",
        );
        expect(rootIdxAfterSync).not.toContain("README.md");

        const replaceKbId = await mkKb(owner, "Wave 3 R1 Replace Semantics");
        const pngBase64 =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const keepConcept = mdDoc(
          "Concept",
          "Keep Concept",
          "Preserved concept across replace imports.",
          "## Body\n\nKept.",
        );
        const dropConcept = mdDoc(
          "Concept",
          "Drop Concept",
          "Omitted concept deleted by replace import.",
          "## Body\n\nDropped.",
        );
        await owner.post(kb(replaceKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/keep.md",
              content: keepConcept,
              encoding: "utf8",
            },
            {
              path: "concepts/drop.md",
              content: dropConcept,
              encoding: "utf8",
            },
            {
              path: "raw/source.md",
              content: "# Raw Source\n\nPreserved on legacy replace.\n",
              encoding: "utf8",
            },
            {
              path: "references/query.sql",
              content: "SELECT 1;\n",
              encoding: "utf8",
            },
            {
              path: "assets/dot.png",
              content: pngBase64,
              encoding: "base64",
            },
            { path: "README.md", content: untypedReadme, encoding: "utf8" },
          ],
        });

        await owner.post(kb(replaceKbId, "/import/okf"), {
          mode: "replace",
          files: [
            {
              path: "concepts/keep.md",
              content: keepConcept,
              encoding: "utf8",
            },
          ],
        });
        const afterLegacyReplace = recs(
          (await owner.get(kb(replaceKbId, "/export/okf"))).files,
        )
          .map((f) => String(f.path))
          .sort();
        expect(afterLegacyReplace).toContain("concepts/keep.md");
        expect(afterLegacyReplace).not.toContain("concepts/drop.md");
        expect(afterLegacyReplace).toContain("raw/source.md");
        expect(afterLegacyReplace).toContain("references/query.sql");
        expect(afterLegacyReplace).toContain("assets/dot.png");
        expect(afterLegacyReplace).toContain("README.md");

        await owner.post(kb(replaceKbId, "/import/okf"), {
          mode: "replace",
          portable: true,
          files: [
            {
              path: "concepts/keep.md",
              content: keepConcept,
              encoding: "utf8",
            },
          ],
        });
        const afterPortableReplace = recs(
          (await owner.get(kb(replaceKbId, "/export/okf"))).files,
        )
          .map((f) => String(f.path))
          .sort();
        expect(afterPortableReplace).toEqual(["concepts/keep.md", "index.md"]);

        const protKbId = await mkKb(owner, "Wave 3 R1 Protected Stable Pages");
        await owner.patch(kb(protKbId), { protectStablePages: true });
        const stableRuleMd = mdDoc(
          "Concept",
          "Protected Stable Policy",
          "Stable page guarded from direct API-key bundle mutation.",
          "## Policy\n\nProtected content.",
          "stable",
        );
        const draftNoteMd = mdDoc(
          "Concept",
          "Mutable Draft Note",
          "Draft page editable by API key.",
          "## Draft\n\nInitial draft.",
          "draft",
        );
        await owner.post(kb(protKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/stable-rule.md",
              content: stableRuleMd,
              encoding: "utf8",
            },
            {
              path: "concepts/draft-note.md",
              content: draftNoteMd,
              encoding: "utf8",
            },
          ],
        });

        const protKey = (
          await owner.createKey({
            name: "Wave 3 R1 Protected Bundle Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [protKbId],
          })
        ).secretKey;
        const protApi = createClient(baseUrl, { token: protKey });

        const impModifyStable = await protApi.post(
          kb(protKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "concepts/stable-rule.md",
                content: `${stableRuleMd}\nUnauthorized mutation.\n`,
                encoding: "utf8",
              },
            ],
          },
          409,
        );
        expect(asRecord(impModifyStable.error).code).toBe("proposal_required");

        const impDeleteStable = await protApi.post(
          kb(protKbId, "/import/okf"),
          {
            mode: "replace",
            portable: true,
            files: [
              {
                path: "concepts/draft-note.md",
                content: draftNoteMd,
                encoding: "utf8",
              },
            ],
          },
          409,
        );
        expect(asRecord(impDeleteStable.error).code).toBe("proposal_required");

        const protHead0 = String(
          (await owner.get(kb(protKbId, "/export/okf"))).headSha,
        );
        const pushModifyStableDry = await protApi.post(
          kb(protKbId, "/bundle/push"),
          {
            expectedHeadSha: protHead0,
            dryRun: true,
            upserts: [
              {
                path: "concepts/stable-rule.md",
                content: `${stableRuleMd}\nUnauthorized push mutation.\n`,
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          409,
        );
        expect(asRecord(pushModifyStableDry.error).code).toBe(
          "proposal_required",
        );

        const pushDeleteStable = await protApi.post(
          kb(protKbId, "/bundle/push"),
          {
            expectedHeadSha: protHead0,
            upserts: [],
            deletes: ["concepts/stable-rule.md"],
          },
          409,
        );
        expect(asRecord(pushDeleteStable.error).code).toBe("proposal_required");

        const identicalImport = await protApi.post(
          kb(protKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "concepts/stable-rule.md",
                content: stableRuleMd,
                encoding: "utf8",
              },
              {
                path: "concepts/draft-note.md",
                content: `${draftNoteMd}\nUpdated draft via import.\n`,
                encoding: "utf8",
              },
            ],
          },
          200,
        );
        expect(identicalImport.importedFiles).toBe(2);

        const protHead1 = String(
          (await owner.get(kb(protKbId, "/export/okf"))).headSha,
        );
        const identicalPush = await protApi.post(
          kb(protKbId, "/bundle/push"),
          {
            expectedHeadSha: protHead1,
            upserts: [
              {
                path: "concepts/stable-rule.md",
                content: stableRuleMd,
                encoding: "utf8",
              },
              {
                path: "concepts/new-draft.md",
                content: mdDoc(
                  "Concept",
                  "New Draft",
                  "Added alongside byte-identical stable page.",
                  "## Body\n\nNew draft.",
                  "draft",
                ),
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          200,
        );
        expect(identicalPush.upsertedCount).toBe(2);

        const capKbId = await mkKb(owner, "Wave 3 R1 16 MiB Projected Cap");
        const chunkBytes = "A".repeat(4_718_592);
        await owner.post(
          kb(capKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "raw/chunk-1.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
          },
          200,
        );
        await owner.post(
          kb(capKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "raw/chunk-2.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
          },
          200,
        );
        const capHead2 = String(
          (await owner.get(kb(capKbId, "/export/okf"))).headSha,
        );
        const capPush3 = await owner.post(
          kb(capKbId, "/bundle/push"),
          {
            expectedHeadSha: capHead2,
            upserts: [
              {
                path: "raw/chunk-3.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          200,
        );
        const capHead3 = String(capPush3.headSha);

        const impOverCap = await owner.post(
          kb(capKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "raw/chunk-4.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
          },
          413,
        );
        expect(asRecord(impOverCap.error).code).toBe("payload_too_large");

        const pushOverCapDry = await owner.post(
          kb(capKbId, "/bundle/push"),
          {
            expectedHeadSha: capHead3,
            dryRun: true,
            upserts: [
              {
                path: "raw/chunk-4.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          413,
        );
        expect(asRecord(pushOverCapDry.error).code).toBe("payload_too_large");

        const pushOverCap = await owner.post(
          kb(capKbId, "/bundle/push"),
          {
            expectedHeadSha: capHead3,
            upserts: [
              {
                path: "raw/chunk-4.txt",
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          413,
        );
        expect(asRecord(pushOverCap.error).code).toBe("payload_too_large");
      },
    );

    test(
      "Wave 3 Round 2 regressions (attestation, storage, MCP, governance & rollback): dialect canonicalization, receipt bindings, git rename, staged rollback, MCP extraPaths, concurrent proposals, and no-op rollback HEAD cache",
      { timeout: 60_000 },
      async () => {
        const attestKbId = await mkKb(owner, "Wave 3 R2 Attestation & Schema");
        const pgPage = "pg-dollar-quote.md";
        const pyPage = "py-exact-bytes.md";
        const pyPath = "references/computations/calc.py";
        const pgSql = "SELECT $$a  b$$ AS val;";
        const pyScript = "def calc(x):\n    return x * 2\n";
        const pgMd = `---
type: Attested Computation
title: Postgres Dollar-Quoted Literal
description: Verifies PostgreSQL dollar-quoted literals preserve inner whitespace.
status: stable
runtime: postgres
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: warehouse://postgres/prod
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Postgres Dollar-Quoted Literal

## Computation

\`\`\`sql
${pgSql}
\`\`\`
`;
        const pyMd = `---
type: Attested Computation
title: Python Exact Artifact Check
description: Verifies non-SQL runtimes compare executed artifacts with exact byte equality.
status: stable
runtime: python
computation: ${pyPath}
parameters:
  - name: x
    type: integer
    required: true
executor:
  resource: runner://python/prod
  receipt:
    - job_id
    - executed_artifact
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Python Exact Artifact Check
`;

        await owner.post(kb(attestKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: pgPage, content: pgMd, encoding: "utf8" },
            { path: pyPath, content: pyScript, encoding: "utf8" },
            { path: pyPage, content: pyMd, encoding: "utf8" },
          ],
        });

        const viewerKey = (
          await owner.createKey({
            name: "R2 Attest Viewer",
            role: "viewer",
            scopes: ["kb:read"],
            allowedKbIds: [attestKbId],
          })
        ).secretKey;
        const recorderKey = (
          await owner.createKey({
            name: "R2 Attest Recorder",
            role: "admin",
            scopes: ["attestation:record"],
            allowedKbIds: [attestKbId],
          })
        ).secretKey;
        const approverKey = (
          await owner.createKey({
            name: "R2 Attest Approver",
            role: "admin",
            scopes: ["kb:read", "attestation:approve"],
            allowedKbIds: [attestKbId],
          })
        ).secretKey;
        const viewer = createClient(baseUrl, { token: viewerKey });
        const recorder = createClient(baseUrl, { token: recorderKey });
        const approver = createClient(baseUrl, { token: approverKey });

        const contracts = new Map(
          recs((await viewer.get(kb(attestKbId, "/computations"))).items).map(
            (item) => [String(item.pagePath), item],
          ),
        );
        const pgContract = contracts.get(pgPage)!;
        const pyContract = contracts.get(pyPage)!;

        await approver.post(kb(attestKbId, "/computations/approve"), {
          pagePath: pgPage,
        });
        await approver.post(kb(attestKbId, "/computations/approve"), {
          pagePath: pyPage,
        });

        await recorder.post(kb(attestKbId, "/computations/receipts"), {
          runtime: "postgres",
          jobId: "pg-dollar-collapsed",
          pagePath: pgPage,
          contractDigest: String(pgContract.contractDigest),
          computationDigest: String(pgContract.computationDigest),
          executedArtifact: "SELECT $$a b$$ AS val;",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { val: "a b" },
        });
        const pgCollapsed = await viewer.post(
          kb(attestKbId, "/computations/attest"),
          {
            pagePath: pgPage,
            jobId: "pg-dollar-collapsed",
            parameters: { year: 2026 },
            claimedResult: { val: "a b" },
          },
        );
        expect(pgCollapsed.attestation).toBe("failed");
        expect(pgCollapsed.gateDecision).toBe("deny");
        expect(pgCollapsed.resultValue).toBeUndefined();

        await recorder.post(kb(attestKbId, "/computations/receipts"), {
          runtime: "postgres",
          jobId: "pg-dollar-exact",
          pagePath: pgPage,
          contractDigest: String(pgContract.contractDigest),
          computationDigest: String(pgContract.computationDigest),
          executedArtifact: "SELECT   $$a  b$$   AS   val;",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { val: "a  b" },
        });
        const pgExact = await viewer.post(
          kb(attestKbId, "/computations/attest"),
          {
            pagePath: pgPage,
            jobId: "pg-dollar-exact",
            parameters: { year: 2026 },
            claimedResult: { val: "a  b" },
          },
        );
        expect(pgExact.attestation).toBe("attested");
        expect(pgExact.gateDecision).toBe("allow");
        expect(pgExact.resultValue).toEqual({ val: "a  b" });

        await recorder.post(kb(attestKbId, "/computations/receipts"), {
          runtime: "python",
          jobId: "py-trailing-space",
          pagePath: pyPage,
          contractDigest: String(pyContract.contractDigest),
          computationDigest: String(pyContract.computationDigest),
          executedArtifact: "def calc(x): \n    return x * 2\n",
          boundParameters: { x: 2 },
          status: "succeeded",
          resultValue: { out: 4 },
        });
        const pyMismatch = await viewer.post(
          kb(attestKbId, "/computations/attest"),
          {
            pagePath: pyPage,
            jobId: "py-trailing-space",
            parameters: { x: 2 },
            claimedResult: { out: 4 },
          },
        );
        expect(pyMismatch.attestation).toBe("failed");
        expect(pyMismatch.gateDecision).toBe("deny");
        expect(pyMismatch.resultValue).toBeUndefined();

        await recorder.post(kb(attestKbId, "/computations/receipts"), {
          runtime: "python",
          jobId: "py-exact-bytes",
          pagePath: pyPage,
          contractDigest: String(pyContract.contractDigest),
          computationDigest: String(pyContract.computationDigest),
          executedArtifact: pyScript,
          boundParameters: { x: 2 },
          status: "succeeded",
          resultValue: { out: 4 },
        });
        const pyExact = await viewer.post(
          kb(attestKbId, "/computations/attest"),
          {
            pagePath: pyPage,
            jobId: "py-exact-bytes",
            parameters: { x: 2 },
            claimedResult: { out: 4 },
          },
        );
        expect(pyExact.attestation).toBe("attested");
        expect(pyExact.gateDecision).toBe("allow");
        expect(pyExact.resultValue).toEqual({ out: 4 });

        const validSchemaInput = {
          runtime: "python",
          jobId: "schema-job-1",
          pagePath: pyPage,
          contractDigest: String(pyContract.contractDigest),
          computationDigest: String(pyContract.computationDigest),
          executedArtifact: pyScript,
        };
        expect(
          RecordComputationReceiptInputSchema.safeParse(validSchemaInput)
            .success,
        ).toBe(true);
        for (const omittedKey of [
          "pagePath",
          "contractDigest",
          "computationDigest",
        ] as const) {
          const partial = { ...validSchemaInput };
          delete partial[omittedKey];
          expect(
            RecordComputationReceiptInputSchema.safeParse(partial).success,
          ).toBe(false);
        }

        const helpDir = harness.tmpDir("okfkb-r2-attest-help-");
        const attestHelp = await runCliAsync(
          ["attest", "record-receipt", "--help"],
          helpDir,
          cleanEnv({
            OKFKB_CONFIG_DIR: path.join(helpDir, "cfg"),
            NO_COLOR: "1",
          }),
        );
        expect(attestHelp.exitCode).toBe(0);
        const recordReceiptLine =
          attestHelp.stdout
            .split("\n")
            .find((line) => line.includes("record-receipt")) ?? "";
        expect(recordReceiptLine).toContain("--page <path>");
        expect(recordReceiptLine).toContain("--contract-digest <sha>");
        expect(recordReceiptLine).toContain("--computation-digest <sha>");
        expect(recordReceiptLine).not.toContain("[--page");
        expect(recordReceiptLine).not.toContain("[--contract-digest");
        expect(recordReceiptLine).not.toContain("[--computation-digest");

        const renameKbId = await mkKb(owner, "Wave 3 R2 Git Rename Batch");
        const oldRenamePath = "concepts/rename-old.md";
        const newRenamePath = "concepts/rename-new.md";
        const renameContent = mdDoc(
          "Concept",
          "Git Rename Detection Resilience",
          "Substantial identical concept content designed to trigger git rename heuristics.",
          "## Overview\n\nParagraph one describes deterministic batch commits with enough identical bytes that Git rename detection would pair the old path deletion and new path creation unless --no-renames is enforced.\n\n## Details\n\nParagraph two reinforces identical content length across multiple lines.",
        );
        await seed(owner, renameKbId, oldRenamePath, renameContent);
        const renameSt =
          runtime.kbService.storageManager.getKbStorage(renameKbId);
        const renameBatch = await renameSt.runBatch(
          "Rename concept via write and delete",
          async (fs) => {
            await fs.write(newRenamePath, renameContent);
            await fs.delete(oldRenamePath);
          },
          { authorName: "e2e-rename" },
        );
        expect(String(renameBatch.revision?.sha ?? "")).toMatch(
          /^[0-9a-f]{7,64}$/iu,
        );
        const renameCommitted = (
          await renameSt.listCommittedTreeFiles()
        ).files.map((f) => f.path);
        expect(renameCommitted).toContain(newRenamePath);
        expect(renameCommitted).not.toContain(oldRenamePath);
        const renameStatus = Bun.spawnSync(["git", "status", "--porcelain"], {
          cwd: renameSt.rootDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(renameStatus.exitCode).toBe(0);
        expect(new TextDecoder().decode(renameStatus.stdout).trim()).toBe("");
        expect(await renameSt.isWorkingTreeClean()).toBe(true);

        const stagedKbId = await mkKb(owner, "Wave 3 R2 Staged Index Rollback");
        const stagedRel = "concepts/staged-target.md";
        const stagedV1 = mdDoc(
          "Concept",
          "Staged Rollback Target",
          "Initial committed revision.",
          "## Body\n\nCommitted v1 content.",
        );
        const stagedV2Index = `${stagedV1}\nPre-staged index version v2.\n`;
        const stagedV3Worktree = `${stagedV1}\nWorking-tree unstaged version v3.\n`;
        const stagedV4Batch = `${stagedV1}\nTransient failed batch version v4.\n`;
        await seed(owner, stagedKbId, stagedRel, stagedV1);
        const stagedSt =
          runtime.kbService.storageManager.getKbStorage(stagedKbId);
        const stagedAbs = path.join(stagedSt.rootDir, stagedRel);
        await writeFile(stagedAbs, stagedV2Index, "utf8");
        expect(
          Bun.spawnSync(["git", "add", "--", stagedRel], {
            cwd: stagedSt.rootDir,
            stdout: "pipe",
            stderr: "pipe",
          }).exitCode,
        ).toBe(0);
        const indexBefore = new TextDecoder()
          .decode(
            Bun.spawnSync(["git", "ls-files", "--stage", "--", stagedRel], {
              cwd: stagedSt.rootDir,
              stdout: "pipe",
              stderr: "pipe",
            }).stdout,
          )
          .trim();
        expect(indexBefore.length).toBeGreaterThan(0);
        await writeFile(stagedAbs, stagedV3Worktree, "utf8");

        const stagedErr = await stagedSt
          .runBatch("Failing batch on pre-staged file", async (fs) => {
            await fs.write(stagedRel, stagedV4Batch);
            throw new Error("abort-staged-batch");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(stagedErr instanceof Error).toBe(true);
        expect(String(stagedErr)).toContain("abort-staged-batch");
        expect(await readFile(stagedAbs, "utf8")).toBe(stagedV3Worktree);
        const indexAfter = new TextDecoder()
          .decode(
            Bun.spawnSync(["git", "ls-files", "--stage", "--", stagedRel], {
              cwd: stagedSt.rootDir,
              stdout: "pipe",
              stderr: "pipe",
            }).stdout,
          )
          .trim();
        expect(indexAfter).toBe(indexBefore);
        const stagedBlob = new TextDecoder().decode(
          Bun.spawnSync(["git", "show", `:${stagedRel}`], {
            cwd: stagedSt.rootDir,
            stdout: "pipe",
            stderr: "pipe",
          }).stdout,
        );
        expect(stagedBlob).toBe(stagedV2Index);

        const mcpKbId = await mkKb(owner, "Wave 3 R2 MCP ExtraPaths");
        const removePage = "concepts/remove-me.md";
        const metaPage = "concepts/meta-only.md";
        const addedPage = "concepts/mcp-added.md";
        await seed(
          owner,
          mcpKbId,
          removePage,
          mdDoc(
            "Concept",
            "Remove Me Page",
            "Page removed via mcpSubmitPlan removePages.",
            "## Body\n\nWill be deleted in HEAD.",
          ),
        );
        await seed(
          owner,
          mcpKbId,
          metaPage,
          mdDoc(
            "Concept",
            "Meta Only Page",
            "Before MCP frontmatter update.",
            "## Body\n\nBody text stays identical so finalizer leaves file untouched.",
          ),
        );
        const metaBefore = await pageMd(owner, mcpKbId, metaPage);
        const mcpSt = runtime.kbService.storageManager.getKbStorage(mcpKbId);
        const draftRel = "drafts/unrelated-mcp-draft.md";
        const draftAbs = path.join(mcpSt.rootDir, draftRel);
        const draftContent =
          "# Unrelated Worktree Draft\n\nMust remain uncommitted after kb_finish.\n";
        await mkdir(path.dirname(draftAbs), { recursive: true });
        await writeFile(draftAbs, draftContent, "utf8");

        const runBegun = await api.mcpTool("kb_begin", {
          kbId: mcpKbId,
          mode: "incremental",
        });
        const sessionId = String(runBegun.sessionId);
        await api.mcpTool("kb_submit_plan", {
          sessionId,
          pages: [
            { path: metaPage, title: "Meta Only Page" },
            { path: addedPage, title: "MCP Added Page" },
          ],
          removePages: [removePage],
        });
        const metaUpdated = metaBefore.replace(
          "Before MCP frontmatter update.",
          "Updated frontmatter only via MCP.",
        );
        expect(metaUpdated).not.toBe(metaBefore);
        await api.mcpTool("kb_submit_page", {
          sessionId,
          page: metaPage,
          markdown: metaUpdated,
        });
        await api.mcpTool("kb_submit_page", {
          sessionId,
          page: addedPage,
          markdown: mdDoc(
            "Concept",
            "MCP Added Page",
            "Added during MCP collaborative session.",
            "## Body\n\nCommitted cleanly via extraPaths.",
          ),
        });
        const finished = await api.mcpTool("kb_finish", {
          sessionId,
          summary: "Finalize MCP extraPaths test",
        });
        expect(finished.status).toBe("finished");
        expect(String(finished.revisionSha ?? "")).toMatch(
          /^[0-9a-f]{7,64}$/iu,
        );

        const mcpCommittedMap = new Map(
          (await mcpSt.listCommittedTreeFiles()).files.map((f) => [
            f.path,
            f.text ?? "",
          ]),
        );
        expect(mcpCommittedMap.has(removePage)).toBe(false);
        expect(mcpCommittedMap.get(metaPage)).toContain(
          "Updated frontmatter only via MCP.",
        );
        expect(mcpCommittedMap.has(addedPage)).toBe(true);
        expect(mcpCommittedMap.has(draftRel)).toBe(false);
        expect(await readFile(draftAbs, "utf8")).toBe(draftContent);
        const mcpGitStatus = new TextDecoder()
          .decode(
            Bun.spawnSync(["git", "status", "--porcelain", "-uall"], {
              cwd: mcpSt.rootDir,
              stdout: "pipe",
              stderr: "pipe",
            }).stdout,
          )
          .trim()
          .split("\n")
          .filter(Boolean);
        expect(mcpGitStatus).toEqual([`?? ${draftRel}`]);

        const concKbId = await mkKb(
          owner,
          "Wave 3 R2 Concurrent Proposal Approvals",
        );
        await seed(
          owner,
          concKbId,
          "concepts/anchor.md",
          mdDoc(
            "Concept",
            "Concurrent Anchor",
            "Initial page so HEAD exists before proposal branches.",
            "## Body\n\nAnchor.",
          ),
        );
        const proposalIds: string[] = [];
        for (let idx = 1; idx <= 5; idx += 1) {
          const created = await owner.post(
            kb(concKbId, "/proposals"),
            {
              path: `concepts/concurrent-${idx}.md`,
              markdown: mdDoc(
                "Concept",
                `Concurrent Proposal ${idx}`,
                `Concurrent approval target ${idx}.`,
                `## Details\n\nApproved concurrently for slot ${idx}.`,
              ),
              summary: `Proposal ${idx}`,
            },
            201,
          );
          proposalIds.push(String(asRecord(created.proposal).id));
        }
        const approvedList = await Promise.all(
          proposalIds.map((pid) =>
            owner.post(kb(concKbId, `/proposals/${pid}/approve`), {}),
          ),
        );
        expect(approvedList).toHaveLength(5);
        for (const res of approvedList) {
          expect(asRecord(res.proposal).status).toBe("approved");
        }
        const concSt = runtime.kbService.storageManager.getKbStorage(concKbId);
        const concCommitted = new Set(
          (await concSt.listCommittedTreeFiles()).files.map((f) => f.path),
        );
        for (let idx = 1; idx <= 5; idx += 1) {
          expect(concCommitted.has(`concepts/concurrent-${idx}.md`)).toBe(true);
        }

        const rbKbId = await mkKb(owner, "Wave 3 R2 No-Op Rollback HEAD Cache");
        const pageA = "concepts/rollback-a.md";
        const pageB = "concepts/rollback-b.md";
        await seed(
          owner,
          rbKbId,
          pageA,
          mdDoc(
            "Concept",
            "Rollback Page A",
            "First committed page.",
            "## Body\n\nVersion A1.",
          ),
        );
        const shaA = String(
          (await owner.get(kb(rbKbId, "/export/okf"))).headSha,
        );
        await seed(
          owner,
          rbKbId,
          pageB,
          mdDoc(
            "Concept",
            "Rollback Page B",
            "Second committed page advancing HEAD.",
            "## Body\n\nVersion B1.",
          ),
        );
        const shaB = String(
          (await owner.get(kb(rbKbId, "/export/okf"))).headSha,
        );
        expect(shaB).not.toBe(shaA);
        expect(
          await runtime.kbService.storageManager.getCachedHeadSha(rbKbId),
        ).toBe(shaB);

        const rbSt = runtime.kbService.storageManager.getKbStorage(rbKbId);
        const directNoOpRev = await rbSt.rollback(pageA, shaA);
        expect(directNoOpRev.sha).toBe(shaB);

        await owner.post(kb(rbKbId, "/pages/rollback"), {
          path: pageA,
          revisionSha: shaA,
        });
        expect(
          await runtime.kbService.storageManager.getCachedHeadSha(rbKbId),
        ).toBe(shaB);
        expect((await owner.get(kb(rbKbId, "/export/okf"))).headSha).toBe(shaB);
      },
    );

    test(
      "Wave 3 Round 2 regressions (bundle CLI, case collisions, import dryRun, conflict sidecars & offline filtering): kb import --portable, status: Stable, case-insensitive guards, dryRun, 409 reporting, sidecar collision avoidance, offline search & viz",
      { timeout: 60_000 },
      async () => {
        const pngBase64 =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const cliImpKbId = await mkKb(
          owner,
          "Wave 3 R2 CLI Import Portable vs Legacy",
        );
        const keepMd = mdDoc(
          "Concept",
          "CLI Keep Concept",
          "Preserved concept across CLI kb import replace.",
          "## Body\n\nKept via CLI.",
        );
        const dropMd = mdDoc(
          "Concept",
          "CLI Drop Concept",
          "Omitted concept deleted by CLI replace.",
          "## Body\n\nDropped via CLI.",
        );
        await owner.post(kb(cliImpKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: "concepts/keep.md", content: keepMd, encoding: "utf8" },
            { path: "concepts/drop.md", content: dropMd, encoding: "utf8" },
            {
              path: "references/query.sql",
              content: "SELECT 1;\n",
              encoding: "utf8",
            },
            { path: "assets/dot.png", content: pngBase64, encoding: "base64" },
            {
              path: "raw/source.md",
              content: "# Raw Source\n\nPreserved by legacy CLI replace.\n",
              encoding: "utf8",
            },
          ],
        });

        const cliImpKey = (
          await owner.createKey({
            name: "R2 CLI Import Key",
            role: "admin",
            scopes: ["kb:read", "kb:write", "kb:admin"],
            allowedKbIds: [cliImpKbId],
          })
        ).secretKey;
        const impWorkDir = harness.tmpDir("okfkb-r2-kb-import-");
        const impEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(impWorkDir, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: cliImpKey,
          NO_COLOR: "1",
        });
        const legacyJsonPath = path.join(impWorkDir, "legacy-replace.json");
        await writeFile(
          legacyJsonPath,
          JSON.stringify({
            files: [{ path: "concepts/keep.md", content: keepMd }],
          }),
          "utf8",
        );

        const cliLegacyRes = await runCliAsync(
          [
            "kb",
            "import",
            legacyJsonPath,
            "--kb",
            cliImpKbId,
            "--mode",
            "replace",
            "--json",
          ],
          impWorkDir,
          impEnv,
        );
        expect(cliLegacyRes.exitCode).toBe(0);
        const pathsAfterCliLegacy = recs(
          (await owner.get(kb(cliImpKbId, "/export/okf"))).files,
        )
          .map((f) => String(f.path))
          .sort();
        expect(pathsAfterCliLegacy).toContain("concepts/keep.md");
        expect(pathsAfterCliLegacy).not.toContain("concepts/drop.md");
        expect(pathsAfterCliLegacy).toContain("references/query.sql");
        expect(pathsAfterCliLegacy).toContain("assets/dot.png");
        expect(pathsAfterCliLegacy).toContain("raw/source.md");

        const cliPortableRes = await runCliAsync(
          [
            "kb",
            "import",
            legacyJsonPath,
            "--kb",
            cliImpKbId,
            "--mode",
            "replace",
            "--portable",
            "--json",
          ],
          impWorkDir,
          impEnv,
        );
        expect(cliPortableRes.exitCode).toBe(0);
        const pathsAfterCliPortable = recs(
          (await owner.get(kb(cliImpKbId, "/export/okf"))).files,
        )
          .map((f) => String(f.path))
          .sort();
        expect(pathsAfterCliPortable).toEqual(["concepts/keep.md", "index.md"]);

        await owner.post(kb(cliImpKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "references/query2.sql",
              content: "SELECT 2;\n",
              encoding: "utf8",
            },
            {
              path: "raw/source2.md",
              content: "# Raw Source 2\n",
              encoding: "utf8",
            },
          ],
        });
        const portableJsonPath = path.join(impWorkDir, "portable-replace.json");
        await writeFile(
          portableJsonPath,
          JSON.stringify({
            portable: true,
            files: [{ path: "concepts/keep.md", content: keepMd }],
          }),
          "utf8",
        );
        const cliJsonPortableRes = await runCliAsync(
          [
            "kb",
            "import",
            portableJsonPath,
            "--kb",
            cliImpKbId,
            "--mode",
            "replace",
            "--json",
          ],
          impWorkDir,
          impEnv,
        );
        expect(cliJsonPortableRes.exitCode).toBe(0);
        const pathsAfterJsonPortable = recs(
          (await owner.get(kb(cliImpKbId, "/export/okf"))).files,
        )
          .map((f) => String(f.path))
          .sort();
        expect(pathsAfterJsonPortable).toEqual([
          "concepts/keep.md",
          "index.md",
        ]);

        const caseKbId = await mkKb(
          owner,
          "Wave 3 R2 Case Status & Path Collisions",
        );
        await owner.patch(kb(caseKbId), { protectStablePages: true });
        const capitalStableMd = `---\ntype: Concept\ntitle: Capitalized Stable Policy\ndescription: Stable page with capitalized status.\nstatus: Stable\n---\n\n# Capitalized Stable Policy\n\n## Rules\n\nProtected with capitalized status.\n`;
        const lowerFooMd = mdDoc(
          "Concept",
          "Lowercase Foo",
          "Existing committed lowercase path.",
          "## Body\n\nCommitted as foo.md.",
          "draft",
        );
        await owner.post(kb(caseKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/capital-stable.md",
              content: capitalStableMd,
              encoding: "utf8",
            },
            { path: "foo.md", content: lowerFooMd, encoding: "utf8" },
          ],
        });

        const caseEditorKey = (
          await owner.createKey({
            name: "R2 Case Protection Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [caseKbId],
          })
        ).secretKey;
        const caseEditor = createClient(baseUrl, { token: caseEditorKey });

        const capImpMut = await caseEditor.post(
          kb(caseKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              {
                path: "concepts/capital-stable.md",
                content: `${capitalStableMd}\nBlocked edit.\n`,
                encoding: "utf8",
              },
            ],
          },
          409,
        );
        expect(asRecord(capImpMut.error).code).toBe("proposal_required");

        const caseHead0 = String(
          (await owner.get(kb(caseKbId, "/export/okf"))).headSha,
        );
        const capPushMut = await caseEditor.post(
          kb(caseKbId, "/bundle/push"),
          {
            expectedHeadSha: caseHead0,
            upserts: [
              {
                path: "concepts/capital-stable.md",
                content: `${capitalStableMd}\nBlocked push edit.\n`,
                encoding: "utf8",
              },
            ],
            deletes: [],
          },
          409,
        );
        expect(asRecord(capPushMut.error).code).toBe("proposal_required");

        await owner.post(
          kb(caseKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [
              { path: "dup.md", content: lowerFooMd, encoding: "utf8" },
              { path: "Dup.md", content: lowerFooMd, encoding: "utf8" },
            ],
          },
          400,
        );
        await owner.post(
          kb(caseKbId, "/bundle/push"),
          {
            expectedHeadSha: caseHead0,
            upserts: [
              { path: "dup.md", content: lowerFooMd, encoding: "utf8" },
              { path: "Dup.md", content: lowerFooMd, encoding: "utf8" },
            ],
            deletes: [],
          },
          400,
        );

        await owner.post(
          kb(caseKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            files: [{ path: "Foo.md", content: lowerFooMd, encoding: "utf8" }],
          },
          409,
        );
        await owner.post(
          kb(caseKbId, "/bundle/push"),
          {
            expectedHeadSha: caseHead0,
            upserts: [
              { path: "Foo.md", content: lowerFooMd, encoding: "utf8" },
            ],
            deletes: [],
          },
          409,
        );

        const dryKbId = await mkKb(owner, "Wave 3 R2 Import DryRun");
        await owner.patch(kb(dryKbId), { protectStablePages: true });
        const dryStableMd = mdDoc(
          "Concept",
          "DryRun Protected Page",
          "Stable page verified under dryRun.",
          "## Section One\n\nStable body.",
          "stable",
        );
        const dryRemovableMd = mdDoc(
          "Concept",
          "DryRun Removable Page",
          "Draft page slated for removal in dryRun.",
          "## Section One\n\nRemovable body.",
          "draft",
        );
        await owner.post(kb(dryKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/stable.md",
              content: dryStableMd,
              encoding: "utf8",
            },
            {
              path: "concepts/removable.md",
              content: dryRemovableMd,
              encoding: "utf8",
            },
            {
              path: "references/old.sql",
              content: "SELECT 1;\n",
              encoding: "utf8",
            },
          ],
        });
        const dryExportBefore = await owner.get(kb(dryKbId, "/export/okf"));
        const dryHeadBefore = String(dryExportBefore.headSha);
        const dryFilesBefore = recs(dryExportBefore.files)
          .map((f) => String(f.path))
          .sort();

        const dryProjectedMd = mdDoc(
          "Concept",
          "DryRun Projected Addition",
          "Projected page counted without mutating Git.",
          "## First Heading\n\nFirst.\n\n## Second Heading\n\nSecond.",
          "draft",
        );
        const dryRes = await owner.post(
          kb(dryKbId, "/import/okf"),
          {
            mode: "replace",
            portable: true,
            dryRun: true,
            files: [
              {
                path: "concepts/stable.md",
                content: dryStableMd,
                encoding: "utf8",
              },
              {
                path: "concepts/projected.md",
                content: dryProjectedMd,
                encoding: "utf8",
              },
            ],
          },
          200,
        );
        expect(dryRes.dryRun).toBe(true);
        expect(dryRes.commitSha).toBeNull();
        expect(dryRes.importedFiles).toBe(2);
        expect(dryRes.removedFiles).toBe(2);
        expect(dryRes.pageCount).toBe(2);
        expect(Number(dryRes.sectionCount)).toBeGreaterThanOrEqual(3);

        const dryExportAfter = await owner.get(kb(dryKbId, "/export/okf"));
        expect(dryExportAfter.headSha).toBe(dryHeadBefore);
        expect(
          recs(dryExportAfter.files)
            .map((f) => String(f.path))
            .sort(),
        ).toEqual(dryFilesBefore);

        const dryEditorKey = (
          await owner.createKey({
            name: "R2 DryRun Editor Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [dryKbId],
          })
        ).secretKey;
        const dryEditor = createClient(baseUrl, { token: dryEditorKey });
        const dryProtErr = await dryEditor.post(
          kb(dryKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            dryRun: true,
            files: [
              {
                path: "concepts/stable.md",
                content: `${dryStableMd}\nUnauthorized dryRun edit.\n`,
                encoding: "utf8",
              },
            ],
          },
          409,
        );
        expect(asRecord(dryProtErr.error).code).toBe("proposal_required");

        const dryCapKbId = await mkKb(owner, "Wave 3 R2 Import DryRun 16 MiB");
        const chunkBytes = "B".repeat(4_718_592);
        for (const chunkName of ["c1.txt", "c2.txt", "c3.txt"]) {
          await owner.post(kb(dryCapKbId, "/import/okf"), {
            mode: "merge",
            portable: true,
            files: [
              {
                path: `raw/${chunkName}`,
                content: chunkBytes,
                encoding: "utf8",
              },
            ],
          });
        }
        const dryCapHead = String(
          (await owner.get(kb(dryCapKbId, "/export/okf"))).headSha,
        );
        const dryOverCap = await owner.post(
          kb(dryCapKbId, "/import/okf"),
          {
            mode: "merge",
            portable: true,
            dryRun: true,
            files: [
              { path: "raw/c4.txt", content: chunkBytes, encoding: "utf8" },
            ],
          },
          413,
        );
        expect(asRecord(dryOverCap.error).code).toBe("payload_too_large");
        expect((await owner.get(kb(dryCapKbId, "/export/okf"))).headSha).toBe(
          dryCapHead,
        );

        const cli409WorkDir = harness.tmpDir("okfkb-r2-bundle-409-");
        const cli409SyncDir = path.join(cli409WorkDir, "sync");
        const cli409Env = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(cli409WorkDir, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: caseEditorKey,
          NO_COLOR: "1",
        });
        const pullProtected = await runCliAsync(
          ["bundle", "pull", cli409SyncDir, "--kb", caseKbId, "--json"],
          cli409WorkDir,
          cli409Env,
        );
        expect(pullProtected.exitCode).toBe(0);
        await writeFile(
          path.join(cli409SyncDir, "concepts", "capital-stable.md"),
          `${capitalStableMd}\nLocal edit triggering 409 proposal_required.\n`,
          "utf8",
        );
        const push409JsonRes = await runCliAsync(
          ["bundle", "push", cli409SyncDir, "--kb", caseKbId, "--json"],
          cli409WorkDir,
          cli409Env,
        );
        expect(push409JsonRes.exitCode).not.toBe(0);
        const push409Parsed = asRecord(JSON.parse(push409JsonRes.stdout));
        expect(push409Parsed.conflict).toBe(true);
        expect(push409Parsed.status).toBe(409);
        expect(push409Parsed.code).toBe("proposal_required");
        expect(push409Parsed.recoveryCommand).toBeUndefined();
        expect(
          `${push409JsonRes.stdout}\n${push409JsonRes.stderr}`.toLowerCase(),
        ).not.toContain("okfkb bundle pull");
        expect(
          `${push409JsonRes.stdout}\n${push409JsonRes.stderr}`.toLowerCase(),
        ).not.toContain("has advanced");

        const push409PlainRes = await runCliAsync(
          ["bundle", "push", cli409SyncDir, "--kb", caseKbId],
          cli409WorkDir,
          cli409Env,
        );
        expect(push409PlainRes.exitCode).not.toBe(0);
        const push409PlainOut = `${push409PlainRes.stdout}\n${push409PlainRes.stderr}`;
        expect(push409PlainOut.toLowerCase()).toContain("proposal");
        expect(push409PlainOut.toLowerCase()).not.toContain(
          "okfkb bundle pull",
        );
        expect(push409PlainOut.toLowerCase()).not.toContain("has advanced");

        const sidecarKbId = await mkKb(
          owner,
          "Wave 3 R2 Conflict Sidecar Collisions",
        );
        await owner.post(kb(sidecarKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: "alpha", content: "alpha-v1\n", encoding: "utf8" },
            {
              path: "beta/child.md",
              content: "beta-child-v1\n",
              encoding: "utf8",
            },
          ],
        });
        const sidecarKey = (
          await owner.createKey({
            name: "R2 Sidecar Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [sidecarKbId],
          })
        ).secretKey;
        const sidecarWorkDir = harness.tmpDir("okfkb-r2-sidecar-");
        const sidecarSyncDir = path.join(sidecarWorkDir, "sync");
        const sidecarEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(sidecarWorkDir, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: sidecarKey,
          NO_COLOR: "1",
        });
        const runSidecarCli = (args: string[]) =>
          runCliAsync(args, sidecarWorkDir, sidecarEnv);

        const sPull0 = await runSidecarCli([
          "bundle",
          "pull",
          sidecarSyncDir,
          "--kb",
          sidecarKbId,
          "--json",
        ]);
        expect(sPull0.exitCode).toBe(0);
        const sHead0 = String(asRecord(JSON.parse(sPull0.stdout)).headSha);

        await writeFile(
          path.join(sidecarSyncDir, "alpha"),
          "alpha-local\n",
          "utf8",
        );
        await writeFile(
          path.join(sidecarSyncDir, "beta", "child.md"),
          "beta-child-local\n",
          "utf8",
        );
        const sPush1 = await owner.post(kb(sidecarKbId, "/bundle/push"), {
          expectedHeadSha: sHead0,
          upserts: [
            { path: "alpha", content: "alpha-remote-v2\n", encoding: "utf8" },
            {
              path: "beta/child.md",
              content: "beta-child-remote-v2\n",
              encoding: "utf8",
            },
          ],
          deletes: [],
        });
        const sPull1 = await runSidecarCli([
          "bundle",
          "pull",
          sidecarSyncDir,
          "--kb",
          sidecarKbId,
          "--json",
        ]);
        expect(sPull1.exitCode).toBe(1);
        expect(
          await readFile(
            path.join(sidecarSyncDir, ".okf", "conflicts", "alpha"),
            "utf8",
          ),
        ).toBe("alpha-remote-v2\n");
        expect(
          await readFile(
            path.join(sidecarSyncDir, ".okf", "conflicts", "beta", "child.md"),
            "utf8",
          ),
        ).toBe("beta-child-remote-v2\n");

        await owner.post(kb(sidecarKbId, "/bundle/push"), {
          expectedHeadSha: String(sPush1.headSha),
          upserts: [
            {
              path: "alpha/nested.md",
              content: "alpha-nested-remote\n",
              encoding: "utf8",
            },
            { path: "beta", content: "beta-file-remote\n", encoding: "utf8" },
          ],
          deletes: ["alpha", "beta/child.md"],
        });
        const sPull2 = await runSidecarCli([
          "bundle",
          "pull",
          sidecarSyncDir,
          "--kb",
          sidecarKbId,
          "--json",
        ]);
        expect(sPull2.exitCode).toBe(1);
        const sPull2Json = asRecord(JSON.parse(sPull2.stdout));
        const sConflicts = recs(sPull2Json.conflicts);
        const alphaStruct = sConflicts.find(
          (c) =>
            c.kind === "structural_conflict" && c.path === "alpha/nested.md",
        );
        const betaStruct = sConflicts.find(
          (c) => c.kind === "structural_conflict" && c.path === "beta",
        );
        expect(alphaStruct).toBeDefined();
        expect(betaStruct).toBeDefined();
        const alphaSidecar = String(alphaStruct?.conflictPath ?? "");
        const betaSidecar = String(betaStruct?.conflictPath ?? "");
        expect(alphaSidecar.startsWith(".okf/conflicts/")).toBe(true);
        expect(alphaSidecar).not.toBe(".okf/conflicts/alpha/nested.md");
        expect(betaSidecar.startsWith(".okf/conflicts/")).toBe(true);
        expect(betaSidecar).not.toBe(".okf/conflicts/beta");
        expect(
          await readFile(path.join(sidecarSyncDir, alphaSidecar), "utf8"),
        ).toBe("alpha-nested-remote\n");
        expect(
          await readFile(path.join(sidecarSyncDir, betaSidecar), "utf8"),
        ).toBe("beta-file-remote\n");
        expect(
          await readFile(
            path.join(sidecarSyncDir, ".okf", "conflicts", "alpha"),
            "utf8",
          ),
        ).toBe("alpha-remote-v2\n");
        expect(
          await readFile(
            path.join(sidecarSyncDir, ".okf", "conflicts", "beta", "child.md"),
            "utf8",
          ),
        ).toBe("beta-child-remote-v2\n");

        const offlineDir = harness.tmpDir("okfkb-r2-offline-filter-");
        const realConceptMd = mdDoc(
          "Concept",
          "Offline Real Concept",
          "Valid OKF concept for offline search and viz filtering.",
          "## Overview\n\nContains zephyrmk771 and links to [Guide](../README.md).",
        );
        const untypedReadmeMd =
          "# Plain Overview\n\nContains quasarzx991 without OKF frontmatter.\n";
        const typedRawMd = mdDoc(
          "Concept",
          "Typed Raw File",
          "Typed concept frontmatter placed under raw/ must be excluded from viz concepts.",
          "## Raw Body\n\nTyped raw file.",
        );
        const typedGeminiMd = mdDoc(
          "Concept",
          "Typed Gemini Instructions",
          "Typed concept frontmatter in GEMINI.md must be excluded from viz concepts.",
          "## Instructions\n\nReserved root instruction file.",
        );
        const typedInstructionsMd = mdDoc(
          "Concept",
          "Typed Instructions File",
          "Typed concept frontmatter in instructions.md must be excluded from viz concepts.",
          "## Instructions\n\nReserved instructions file.",
        );
        const untypedAgentsMd =
          "# Agent Instructions\n\nPlain untyped AGENTS.md instruction file.\n";
        await mkdir(path.join(offlineDir, "concepts"), { recursive: true });
        await writeFile(
          path.join(offlineDir, "concepts", "real.md"),
          realConceptMd,
          "utf8",
        );
        await writeFile(
          path.join(offlineDir, "README.md"),
          untypedReadmeMd,
          "utf8",
        );

        const offlineCfgDir = harness.tmpDir("okfkb-r2-offline-cfg-");
        const offlineEnv = cleanEnv({
          OKFKB_CONFIG_DIR: offlineCfgDir,
          NO_COLOR: "1",
        });
        const readmeSearch = await runCliAsync(
          [
            "search",
            "quasarzx991",
            "--local",
            offlineDir,
            "--mode",
            "graph",
            "--expand-hops",
            "1",
            "--json",
          ],
          offlineCfgDir,
          offlineEnv,
        );
        expect(readmeSearch.exitCode).toBe(0);
        expect(
          recs(asRecord(JSON.parse(readmeSearch.stdout)).results),
        ).toHaveLength(0);

        const realSearch = await runCliAsync(
          [
            "search",
            "zephyrmk771",
            "--local",
            offlineDir,
            "--mode",
            "graph",
            "--expand-hops",
            "1",
            "--json",
          ],
          offlineCfgDir,
          offlineEnv,
        );
        expect(realSearch.exitCode).toBe(0);
        const realPages = recs(
          asRecord(JSON.parse(realSearch.stdout)).results,
        ).map((r) => String(r.page));
        expect(realPages).toContain("concepts/real.md");
        expect(realPages).not.toContain("README.md");

        const { html: vizHtml } = renderOkfVizHtml({
          kbId: "viz-filter-test",
          kbName: "Viz Concept Filter Test",
          files: [
            {
              path: "concepts/real.md",
              content: realConceptMd,
              encoding: "utf8",
            },
            { path: "raw/foo.md", content: typedRawMd, encoding: "utf8" },
            { path: "GEMINI.md", content: typedGeminiMd, encoding: "utf8" },
            {
              path: "instructions.md",
              content: typedInstructionsMd,
              encoding: "utf8",
            },
            { path: "AGENTS.md", content: untypedAgentsMd, encoding: "utf8" },
            { path: "README.md", content: untypedReadmeMd, encoding: "utf8" },
          ],
        });
        const dataMatch = /const DATA = (\{[\s\S]*?\});\n/u.exec(vizHtml);
        expect(dataMatch).not.toBeNull();
        const vizData = asRecord(JSON.parse(dataMatch![1]!));
        const vizConceptPaths = recs(vizData.concepts).map((c) =>
          String(c.path),
        );
        expect(vizConceptPaths).toEqual(["concepts/real.md"]);
        const vizAssetKinds = new Map(
          recs(vizData.assets).map((a) => [String(a.path), String(a.kind)]),
        );
        expect(vizAssetKinds.get("concepts/real.md")).toBe("concept");
        expect(vizAssetKinds.get("raw/foo.md")).not.toBe("concept");
        expect(vizAssetKinds.get("GEMINI.md")).not.toBe("concept");
        expect(vizAssetKinds.get("instructions.md")).not.toBe("concept");
        expect(vizAssetKinds.get("AGENTS.md")).not.toBe("concept");
        expect(vizAssetKinds.get("README.md")).not.toBe("concept");
      },
    );

    test(
      "Wave 3 Round 3 regressions (attestation, MCP concurrency & protection, worktree isolation, metadata lock & runBatch): Unicode dollar tags, inline CRLF bytes, concurrent MCP submit/replan, live protected-page MCP guard, draft exclusion in finalizer/search, concurrent PATCH/reindex, and runBatch ITA/ENOTDIR/rollback errors",
      { timeout: 60_000 },
      async () => {
        const r3AttestKbId = await mkKb(
          owner,
          "Wave 3 R3 Attestation Unicode & CRLF",
        );
        const pgUniPage = "pg-unicode-dollar.md";
        const inlineLfPage = "inline-py-lf.md";
        const inlineCrlfPage = "inline-py-crlf.md";
        const pgUniMd = `---
type: Attested Computation
title: Postgres Unicode Dollar Tag
description: Verifies PostgreSQL Unicode dollar-quoted literals preserve inner whitespace.
status: stable
runtime: postgres
parameters:
  - name: year
    type: integer
    required: true
executor:
  resource: warehouse://postgres/prod
  receipt:
    - job_id
    - executed_sql
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Postgres Unicode Dollar Tag

## Computation

\`\`\`sql
SELECT $é$a  b$é$;
\`\`\`
`;
        const pyInlineHeader = `---
type: Attested Computation
title: Inline Python EOL Check
description: Verifies inline fenced code blocks preserve CRLF vs LF bytes.
status: stable
runtime: python
parameters:
  - name: x
    type: integer
    required: true
executor:
  resource: runner://python/prod
  receipt:
    - job_id
    - executed_artifact
    - result
attester:
  resource: service://okf-attester/prod
stale_after: "2099-12-31"
---

# Inline Python EOL Check

## Computation

\`\`\`python
`;
        const pyLfBody = "def calc(x):\n    return x * 2";
        const pyCrlfBody = "def calc(x):\r\n    return x * 2";
        const inlineLfMd = `${pyInlineHeader}${pyLfBody}\n\`\`\`\n`;
        const inlineCrlfMd = `${pyInlineHeader}${pyCrlfBody}\r\n\`\`\`\n`;

        await owner.post(kb(r3AttestKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: pgUniPage, content: pgUniMd, encoding: "utf8" },
            { path: inlineLfPage, content: inlineLfMd, encoding: "utf8" },
            { path: inlineCrlfPage, content: inlineCrlfMd, encoding: "utf8" },
          ],
        });

        const [r3ViewerKey, r3RecorderKey, r3ApproverKey] = await Promise.all([
          owner
            .createKey({
              name: "R3 Attest Viewer",
              role: "viewer",
              scopes: ["kb:read"],
              allowedKbIds: [r3AttestKbId],
            })
            .then((k) => k.secretKey),
          owner
            .createKey({
              name: "R3 Attest Recorder",
              role: "admin",
              scopes: ["attestation:record"],
              allowedKbIds: [r3AttestKbId],
            })
            .then((k) => k.secretKey),
          owner
            .createKey({
              name: "R3 Attest Approver",
              role: "admin",
              scopes: ["kb:read", "attestation:approve"],
              allowedKbIds: [r3AttestKbId],
            })
            .then((k) => k.secretKey),
        ]);
        const r3Viewer = createClient(baseUrl, { token: r3ViewerKey });
        const r3Recorder = createClient(baseUrl, { token: r3RecorderKey });
        const r3Approver = createClient(baseUrl, { token: r3ApproverKey });

        const r3Contracts = new Map(
          recs(
            (await r3Viewer.get(kb(r3AttestKbId, "/computations"))).items,
          ).map((item) => [String(item.pagePath), item]),
        );
        const pgUniContract = r3Contracts.get(pgUniPage)!;
        const inlineLfContract = r3Contracts.get(inlineLfPage)!;
        const inlineCrlfContract = r3Contracts.get(inlineCrlfPage)!;

        expect(String(inlineCrlfContract.computationDigest)).not.toBe(
          String(inlineLfContract.computationDigest),
        );

        for (const pagePath of [pgUniPage, inlineLfPage, inlineCrlfPage]) {
          await r3Approver.post(kb(r3AttestKbId, "/computations/approve"), {
            pagePath,
          });
        }

        await r3Recorder.post(kb(r3AttestKbId, "/computations/receipts"), {
          runtime: "postgres",
          jobId: "r3-pg-unicode-collapsed",
          pagePath: pgUniPage,
          contractDigest: String(pgUniContract.contractDigest),
          computationDigest: String(pgUniContract.computationDigest),
          executedArtifact: "SELECT $é$a b$é$;",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { val: "a b" },
        });
        const pgUniFail = await r3Viewer.post(
          kb(r3AttestKbId, "/computations/attest"),
          {
            pagePath: pgUniPage,
            jobId: "r3-pg-unicode-collapsed",
            parameters: { year: 2026 },
            claimedResult: { val: "a b" },
          },
        );
        expect(pgUniFail.attestation).toBe("failed");
        expect(pgUniFail.gateDecision).toBe("deny");
        expect(pgUniFail.resultValue).toBeUndefined();

        await r3Recorder.post(kb(r3AttestKbId, "/computations/receipts"), {
          runtime: "postgres",
          jobId: "r3-pg-unicode-exact",
          pagePath: pgUniPage,
          contractDigest: String(pgUniContract.contractDigest),
          computationDigest: String(pgUniContract.computationDigest),
          executedArtifact: "SELECT   $é$a  b$é$;",
          boundParameters: { year: 2026 },
          status: "succeeded",
          resultValue: { val: "a  b" },
        });
        const pgUniPass = await r3Viewer.post(
          kb(r3AttestKbId, "/computations/attest"),
          {
            pagePath: pgUniPage,
            jobId: "r3-pg-unicode-exact",
            parameters: { year: 2026 },
            claimedResult: { val: "a  b" },
          },
        );
        expect(pgUniPass.attestation).toBe("attested");
        expect(pgUniPass.gateDecision).toBe("allow");

        await r3Recorder.post(kb(r3AttestKbId, "/computations/receipts"), {
          runtime: "python",
          jobId: "r3-crlf-with-lf-artifact",
          pagePath: inlineCrlfPage,
          contractDigest: String(inlineCrlfContract.contractDigest),
          computationDigest: String(inlineCrlfContract.computationDigest),
          executedArtifact: pyLfBody,
          boundParameters: { x: 3 },
          status: "succeeded",
          resultValue: { out: 6 },
        });
        const crlfCrossFail = await r3Viewer.post(
          kb(r3AttestKbId, "/computations/attest"),
          {
            pagePath: inlineCrlfPage,
            jobId: "r3-crlf-with-lf-artifact",
            parameters: { x: 3 },
            claimedResult: { out: 6 },
          },
        );
        expect(crlfCrossFail.attestation).toBe("failed");
        expect(crlfCrossFail.gateDecision).toBe("deny");
        expect(crlfCrossFail.resultValue).toBeUndefined();

        await r3Recorder.post(kb(r3AttestKbId, "/computations/receipts"), {
          runtime: "python",
          jobId: "r3-lf-with-crlf-artifact",
          pagePath: inlineLfPage,
          contractDigest: String(inlineLfContract.contractDigest),
          computationDigest: String(inlineLfContract.computationDigest),
          executedArtifact: pyCrlfBody,
          boundParameters: { x: 3 },
          status: "succeeded",
          resultValue: { out: 6 },
        });
        const lfCrossFail = await r3Viewer.post(
          kb(r3AttestKbId, "/computations/attest"),
          {
            pagePath: inlineLfPage,
            jobId: "r3-lf-with-crlf-artifact",
            parameters: { x: 3 },
            claimedResult: { out: 6 },
          },
        );
        expect(lfCrossFail.attestation).toBe("failed");
        expect(lfCrossFail.gateDecision).toBe("deny");
        expect(lfCrossFail.resultValue).toBeUndefined();

        await r3Recorder.post(kb(r3AttestKbId, "/computations/receipts"), {
          runtime: "python",
          jobId: "r3-crlf-exact",
          pagePath: inlineCrlfPage,
          contractDigest: String(inlineCrlfContract.contractDigest),
          computationDigest: String(inlineCrlfContract.computationDigest),
          executedArtifact: pyCrlfBody,
          boundParameters: { x: 3 },
          status: "succeeded",
          resultValue: { out: 6 },
        });
        const crlfExactPass = await r3Viewer.post(
          kb(r3AttestKbId, "/computations/attest"),
          {
            pagePath: inlineCrlfPage,
            jobId: "r3-crlf-exact",
            parameters: { x: 3 },
            claimedResult: { out: 6 },
          },
        );
        expect(crlfExactPass.attestation).toBe("attested");
        expect(crlfExactPass.gateDecision).toBe("allow");

        const mcpToolError = async (
          client: ApiClient,
          name: string,
          args: Rec,
        ) => {
          const r = await client.mcp("tools/call", { name, arguments: args });
          expect(r.status).toBe(200);
          const res = asRecord(r.json?.result);
          expect(res.isError).toBe(true);
          return asRecord(
            JSON.parse(String(asRecord(asArray(res.content)[0]).text)),
          );
        };

        const r3McpRaceKbId = await mkKb(
          owner,
          "Wave 3 R3 MCP Concurrent Submit & Replan",
        );
        const r3Anchor = "concepts/r3-anchor.md";
        const r3RemovePlan1 = "concepts/r3-remove-plan1.md";
        await seed(
          owner,
          r3McpRaceKbId,
          r3Anchor,
          mdDoc(
            "Concept",
            "R3 Anchor",
            "Anchor page for concurrent MCP test.",
            "## Body\n\nAnchor.",
          ),
        );
        await seed(
          owner,
          r3McpRaceKbId,
          r3RemovePlan1,
          mdDoc(
            "Concept",
            "R3 Remove Plan 1",
            "Page removed in first plan before replan.",
            "## Body\n\nWill be deleted.",
          ),
        );

        const raceRun = await api.mcpTool("kb_begin", {
          kbId: r3McpRaceKbId,
          mode: "incremental",
        });
        const raceSessionId = String(raceRun.sessionId);
        const concTargets = [
          "concepts/r3-conc-a.md",
          "concepts/r3-conc-b.md",
          "concepts/r3-conc-c.md",
        ];
        await api.mcpTool("kb_submit_plan", {
          sessionId: raceSessionId,
          pages: concTargets.map((p, idx) => ({
            path: p,
            title: `R3 Conc ${idx + 1}`,
          })),
          removePages: [r3RemovePlan1],
        });
        const concSubmitResults = await Promise.all(
          concTargets.map((page, idx) =>
            api.mcpTool("kb_submit_page", {
              sessionId: raceSessionId,
              page,
              markdown: mdDoc(
                "Concept",
                `R3 Conc ${idx + 1}`,
                `Concurrent MCP submit ${idx + 1}.`,
                `## Body\n\nConcurrent payload ${idx + 1}.`,
              ),
            }),
          ),
        );
        expect(concSubmitResults.every((res) => res.completed === true)).toBe(
          true,
        );
        const afterConcNext = await api.mcpTool("kb_next_page", {
          sessionId: raceSessionId,
        });
        expect(afterConcNext.done).toBe(true);
        expect(afterConcNext.remaining).toBe(0);

        const replanPage = "concepts/r3-replan-d.md";
        await api.mcpTool("kb_submit_plan", {
          sessionId: raceSessionId,
          pages: [{ path: replanPage, title: "R3 Replan D" }],
        });
        await api.mcpTool("kb_submit_page", {
          sessionId: raceSessionId,
          page: replanPage,
          markdown: mdDoc(
            "Concept",
            "R3 Replan D",
            "Submitted after replan preserving earlier touched pages.",
            "## Body\n\nReplanned page.",
          ),
        });
        const raceFinished = await api.mcpTool("kb_finish", {
          sessionId: raceSessionId,
          summary: "Finalize concurrent MCP submit and replan",
        });
        expect(raceFinished.status).toBe("finished");
        expect(String(raceFinished.revisionSha ?? "")).toMatch(
          /^[0-9a-f]{7,64}$/iu,
        );
        expect(asArray(raceFinished.completedPages).map(String).sort()).toEqual(
          [...concTargets, replanPage].sort(),
        );

        const raceSt =
          runtime.kbService.storageManager.getKbStorage(r3McpRaceKbId);
        const raceCommittedPaths = new Set(
          (await raceSt.listCommittedTreeFiles()).files.map((f) => f.path),
        );
        for (const p of [r3Anchor, ...concTargets, replanPage]) {
          expect(raceCommittedPaths.has(p)).toBe(true);
        }
        expect(raceCommittedPaths.has(r3RemovePlan1)).toBe(false);
        expect(await raceSt.isWorkingTreeClean()).toBe(true);

        const postFinishErr = await mcpToolError(api, "kb_submit_page", {
          sessionId: raceSessionId,
          page: "concepts/r3-after-finish.md",
          markdown: mdDoc(
            "Concept",
            "After Finish",
            "Rejected because run is finished.",
            "## Body\n\nLate write.",
          ),
        });
        expect(postFinishErr.status).toBe(400);

        const r3McpProtKbId = await mkKb(
          owner,
          "Wave 3 R3 MCP Live Protected Pages",
        );
        const r3ProtKey = (
          await owner.createKey({
            name: "R3 MCP Protected Key",
            role: "admin",
            scopes: ["kb:read", "kb:write", "kb:admin"],
            allowedKbIds: [r3McpProtKbId],
          })
        ).secretKey;
        const r3ProtApi = createClient(baseUrl, { token: r3ProtKey });
        const r3ProtSrcId = await owner.uploadSource(
          r3McpProtKbId,
          "stable-policy-source.md",
          "# Stable Policy Source\n\nProtected policy baseline.\n",
        );
        const stableMcpPath = "concepts/stable-mcp.md";
        const draftMcpPath = "concepts/draft-mcp.md";
        const seedRun = await r3ProtApi.mcpTool("kb_begin", {
          kbId: r3McpProtKbId,
          mode: "incremental",
        });
        const seedSessionId = String(seedRun.sessionId);
        await r3ProtApi.mcpTool("kb_submit_plan", {
          sessionId: seedSessionId,
          pages: [
            { path: stableMcpPath, title: "Stable MCP Page" },
            { path: draftMcpPath, title: "Draft MCP Page" },
          ],
        });
        await r3ProtApi.mcpTool("kb_submit_page", {
          sessionId: seedSessionId,
          page: stableMcpPath,
          markdown: mdDoc(
            "Concept",
            "Stable MCP Page",
            "Protected stable page with grounded claim.",
            "## Policy\n\nOriginal protected policy.",
            "stable",
          ),
          claims: [
            {
              op: "add",
              statement: "Protected MCP policy claim must survive.",
              evidence: [{ resource: `doc://${r3ProtSrcId}` }],
            },
          ],
        });
        await r3ProtApi.mcpTool("kb_submit_page", {
          sessionId: seedSessionId,
          page: draftMcpPath,
          markdown: mdDoc(
            "Concept",
            "Draft MCP Page",
            "Sibling draft page that must not be deleted on failed plan.",
            "## Notes\n\nDraft sibling.",
            "draft",
          ),
        });
        await r3ProtApi.mcpTool("kb_finish", {
          sessionId: seedSessionId,
          summary: "Seed stable MCP page with claim",
        });

        const protSt =
          runtime.kbService.storageManager.getKbStorage(r3McpProtKbId);
        const stableBefore = await protSt.read(stableMcpPath);
        const claimsBefore = recs(
          (
            await r3ProtApi.mcpTool("kb_inspect_page_claims", {
              kbId: r3McpProtKbId,
              page: stableMcpPath,
            })
          ).claims,
        );
        expect(claimsBefore).toHaveLength(1);
        const stableClaimId = String(claimsBefore[0]!.id);

        const protRun = await r3ProtApi.mcpTool("kb_begin", {
          kbId: r3McpProtKbId,
          mode: "incremental",
        });
        const protSessionId = String(protRun.sessionId);
        await owner.patch(kb(r3McpProtKbId), { protectStablePages: true });

        const planProtErr = await mcpToolError(r3ProtApi, "kb_submit_plan", {
          sessionId: protSessionId,
          pages: [{ path: "concepts/r3-safe-new.md", title: "Safe New" }],
          removePages: [draftMcpPath, "concepts/STABLE-MCP.md"],
        });
        expect(planProtErr.status).toBe(409);
        expect(planProtErr.error).toBe("proposal_required");
        expect(await protSt.exists(stableMcpPath)).toBe(true);
        expect(await protSt.exists(draftMcpPath)).toBe(true);
        expect(await protSt.read(stableMcpPath)).toBe(stableBefore);
        expect(
          recs(
            (
              await r3ProtApi.mcpTool("kb_inspect_page_claims", {
                kbId: r3McpProtKbId,
                page: stableMcpPath,
              })
            ).claims,
          ).map((c) => String(c.id)),
        ).toEqual([stableClaimId]);

        const submitProtErr = await mcpToolError(r3ProtApi, "kb_submit_page", {
          sessionId: protSessionId,
          page: stableMcpPath,
          markdown: `${stableBefore}\nUnauthorized MCP overwrite.\n`,
          claims: [{ op: "retract", id: stableClaimId }],
        });
        expect(submitProtErr.status).toBe(409);
        expect(submitProtErr.error).toBe("proposal_required");

        const submitCaseErr = await mcpToolError(r3ProtApi, "kb_submit_page", {
          sessionId: protSessionId,
          page: "concepts/STABLE-MCP.md",
          markdown: `${stableBefore}\nUnauthorized case-variant overwrite.\n`,
        });
        expect(submitCaseErr.status).toBe(409);
        expect(submitCaseErr.error).toBe("proposal_required");
        expect(await protSt.read(stableMcpPath)).toBe(stableBefore);
        expect(
          recs(
            (
              await r3ProtApi.mcpTool("kb_inspect_page_claims", {
                kbId: r3McpProtKbId,
                page: stableMcpPath,
              })
            ).claims,
          ).map((c) => String(c.id)),
        ).toEqual([stableClaimId]);
        expect(await protSt.isWorkingTreeClean()).toBe(true);

        const r3DraftKbId = await mkKb(
          owner,
          "Wave 3 R3 Finalize & Reindex Exclude Drafts",
        );
        const committedPage = "concepts/committed-item.md";
        await seed(
          owner,
          r3DraftKbId,
          committedPage,
          mdDoc(
            "Concept",
            "Committed Item",
            "Committed page visible in index and search.",
            "## Details\n\nContains r3committedtok91.",
          ),
        );
        const draftSt =
          runtime.kbService.storageManager.getKbStorage(r3DraftKbId);
        const unrelatedDraftRel = "concepts/unrelated-draft.md";
        const unrelatedDraftAbs = path.join(draftSt.rootDir, unrelatedDraftRel);
        const unrelatedDraftMd = mdDoc(
          "Concept",
          "Unrelated Worktree Draft",
          "Untracked typed Markdown draft that must stay out of index and search.",
          "## Secret\n\nContains r3untrackedtok88.",
        );
        await mkdir(path.dirname(unrelatedDraftAbs), { recursive: true });
        await writeFile(unrelatedDraftAbs, unrelatedDraftMd, "utf8");

        const draftRun = await api.mcpTool("kb_begin", {
          kbId: r3DraftKbId,
          mode: "incremental",
        });
        const draftSessionId = String(draftRun.sessionId);
        const batchCommittedPage = "concepts/batch-committed.md";
        await api.mcpTool("kb_submit_plan", {
          sessionId: draftSessionId,
          pages: [{ path: batchCommittedPage, title: "Batch Committed" }],
        });
        await api.mcpTool("kb_submit_page", {
          sessionId: draftSessionId,
          page: batchCommittedPage,
          markdown: mdDoc(
            "Concept",
            "Batch Committed",
            "Committed during finalization while draft sits untracked.",
            "## Details\n\nContains r3batchtok77.",
          ),
        });
        const draftFinished = await api.mcpTool("kb_finish", {
          sessionId: draftSessionId,
          summary: "Finalize excluding untracked draft",
        });
        expect(draftFinished.status).toBe("finished");

        const draftCommittedMap = new Map(
          (await draftSt.listCommittedTreeFiles()).files.map((f) => [
            f.path,
            f.text ?? "",
          ]),
        );
        expect(draftCommittedMap.has(committedPage)).toBe(true);
        expect(draftCommittedMap.has(batchCommittedPage)).toBe(true);
        expect(draftCommittedMap.has(unrelatedDraftRel)).toBe(false);
        const committedRootIndex = draftCommittedMap.get("index.md") ?? "";
        const committedConceptsIndex =
          draftCommittedMap.get("concepts/index.md") ?? "";
        expect(committedConceptsIndex).toContain("committed-item.md");
        expect(committedConceptsIndex).toContain("batch-committed.md");
        expect(committedConceptsIndex).not.toContain("unrelated-draft.md");
        expect(committedConceptsIndex).not.toContain(
          "Unrelated Worktree Draft",
        );
        expect(committedRootIndex).not.toContain("unrelated-draft.md");
        expect(committedRootIndex).not.toContain("Unrelated Worktree Draft");

        const reindexRes = await owner.post(kb(r3DraftKbId, "/reindex"), {});
        expect(reindexRes.pageCount).toBe(2);
        expect(
          recs((await owner.search(r3DraftKbId, "r3untrackedtok88")).results),
        ).toHaveLength(0);
        expect(
          recs(
            (await owner.search(r3DraftKbId, "r3committedtok91")).results,
          ).map((r) => String(r.page)),
        ).toContain(committedPage);
        expect(await readFile(unrelatedDraftAbs, "utf8")).toBe(
          unrelatedDraftMd,
        );

        const r3MetaKbId = await mkKb(
          owner,
          "Wave 3 R3 Concurrent Metadata & Reindex",
        );
        await seed(
          owner,
          r3MetaKbId,
          "concepts/meta-init.md",
          mdDoc(
            "Concept",
            "Meta Init",
            "Initial concept for concurrent metadata patch test.",
            "## Body\n\nInitial page.",
          ),
        );
        await Promise.all([
          owner.patch(kb(r3MetaKbId), { protectStablePages: true }),
          seed(
            owner,
            r3MetaKbId,
            "concepts/meta-w1.md",
            mdDoc(
              "Concept",
              "Meta W1",
              "Concurrent page write 1.",
              "## Body\n\nConcurrent page 1.",
            ),
          ),
          seed(
            owner,
            r3MetaKbId,
            "concepts/meta-w2.md",
            mdDoc(
              "Concept",
              "Meta W2",
              "Concurrent page write 2.",
              "## Body\n\nConcurrent page 2.",
            ),
          ),
          owner.post(kb(r3MetaKbId, "/reindex"), {}),
        ]);
        const metaAfterWave1 = asRecord((await owner.get(kb(r3MetaKbId))).kb);
        expect(metaAfterWave1.protectStablePages).toBe(true);
        expect(metaAfterWave1.pageCount).toBe(3);

        await Promise.all([
          owner.patch(kb(r3MetaKbId), {
            description: "Concurrent description preserved",
          }),
          seed(
            owner,
            r3MetaKbId,
            "concepts/meta-w3.md",
            mdDoc(
              "Concept",
              "Meta W3",
              "Concurrent page write 3.",
              "## Body\n\nConcurrent page 3.",
            ),
          ),
          owner.post(kb(r3MetaKbId, "/reindex"), {}),
        ]);
        const metaAfterWave2 = asRecord((await owner.get(kb(r3MetaKbId))).kb);
        expect(metaAfterWave2.protectStablePages).toBe(true);
        expect(metaAfterWave2.description).toBe(
          "Concurrent description preserved",
        );
        expect(metaAfterWave2.pageCount).toBe(4);

        const r3BatchKbId = await mkKb(
          owner,
          "Wave 3 R3 runBatch ITA ENOTDIR & Rollback",
        );
        await seed(
          owner,
          r3BatchKbId,
          "concepts/batch-anchor.md",
          mdDoc(
            "Concept",
            "Batch Anchor",
            "Initial committed page for runBatch checks.",
            "## Body\n\nAnchor.",
          ),
        );
        const r3BatchSt =
          runtime.kbService.storageManager.getKbStorage(r3BatchKbId);
        const gitRun = (args: string[]) => {
          const res = Bun.spawnSync(["git", ...args], {
            cwd: r3BatchSt.rootDir,
            stdout: "pipe",
            stderr: "pipe",
          });
          expect(res.exitCode).toBe(0);
          return new TextDecoder().decode(res.stdout);
        };
        const parseGitFlags = (out: string) =>
          Number.parseInt(
            /\bflags:\s*(?:0x)?([0-9a-f]+)/iu.exec(out)?.[1] ?? "0",
            16,
          );

        const itaRel = "concepts/ita-page.md";
        const itaAbs = path.join(r3BatchSt.rootDir, itaRel);
        const itaInitial = mdDoc(
          "Concept",
          "ITA Page",
          "Pre-existing intent-to-add file.",
          "## Body\n\nOriginal ITA content.",
        );
        await writeFile(itaAbs, itaInitial, "utf8");
        gitRun(["add", "-N", "--", itaRel]);
        const lsBefore = gitRun([
          "ls-files",
          "--stage",
          "--debug",
          "--",
          itaRel,
        ]);
        const statusBefore = gitRun([
          "status",
          "--porcelain",
          "--",
          itaRel,
        ]).trimEnd();
        expect((parseGitFlags(lsBefore) & 0x20000000) !== 0).toBe(true);
        expect(statusBefore).toBe(` A ${itaRel}`);

        const itaErr = await r3BatchSt
          .runBatch("Failing batch touching ITA path", async (fs) => {
            await fs.write(itaRel, `${itaInitial}\nTransient failed write.\n`);
            throw new Error("abort-ita-batch");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(itaErr instanceof Error).toBe(true);
        expect(String(itaErr)).toContain("abort-ita-batch");
        expect(await readFile(itaAbs, "utf8")).toBe(itaInitial);
        const lsAfter = gitRun([
          "ls-files",
          "--stage",
          "--debug",
          "--",
          itaRel,
        ]);
        const statusAfter = gitRun([
          "status",
          "--porcelain",
          "--",
          itaRel,
        ]).trimEnd();
        expect((parseGitFlags(lsAfter) & 0x20000000) !== 0).toBe(true);
        expect(statusAfter).toBe(statusBefore);

        const blockerAbs = path.join(
          r3BatchSt.rootDir,
          "concepts",
          "not-a-dir",
        );
        await writeFile(blockerAbs, "regular-file\n", "utf8");
        const enotdirErr = await r3BatchSt
          .runBatch("ENOTDIR delete probe", async (fs) => {
            await fs.delete("concepts/not-a-dir/child.md");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(enotdirErr instanceof Error).toBe(true);
        expect(
          typeof enotdirErr === "object" &&
            enotdirErr !== null &&
            "code" in enotdirErr
            ? (enotdirErr as { code?: unknown }).code
            : undefined,
        ).toBe("ENOTDIR");

        const indexLockAbs = path.join(r3BatchSt.rootDir, ".git", "index.lock");
        const rollbackErr = await r3BatchSt
          .runBatch("Rollback error propagation probe", async (fs) => {
            await fs.write("concepts/rb-err-probe.md", "transient\n");
            await writeFile(indexLockAbs, "lock\n", "utf8");
            throw new Error("abort-with-rollback-err");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        await rm(indexLockAbs, { force: true });
        expect(rollbackErr instanceof AggregateError).toBe(true);
        const aggErr = rollbackErr as AggregateError;
        expect(aggErr.errors.length).toBeGreaterThanOrEqual(2);
        expect(String(aggErr.errors[0])).toContain("abort-with-rollback-err");
        expect(aggErr.message).toContain("rollback failed");
      },
    );

    test(
      "Wave 3 Round 3 regressions (CLI import, case-only replacement & overlong conflict sidecar): base64 markdown legacy replace, case-variant push/import rejection, and 250-char modify_delete fallback",
      { timeout: 60_000 },
      async () => {
        const r3ImpKbId = await mkKb(
          owner,
          "Wave 3 R3 Base64 MD Legacy Replace",
        );
        const b64KeepMd = mdDoc(
          "Concept",
          "Base64 Keep Concept",
          "Preserved via base64-encoded markdown legacy replace.",
          "## Body\n\nKept with base64 encoding.",
        );
        const b64DropMd = mdDoc(
          "Concept",
          "Base64 Drop Concept",
          "Removed during legacy replace.",
          "## Body\n\nDropped concept.",
        );
        await owner.post(kb(r3ImpKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: "concepts/b64-keep.md",
              content: b64KeepMd,
              encoding: "utf8",
            },
            {
              path: "concepts/b64-drop.md",
              content: b64DropMd,
              encoding: "utf8",
            },
            {
              path: "references/keep-query.sql",
              content: "SELECT 42;\n",
              encoding: "utf8",
            },
            {
              path: "raw/keep-source.md",
              content:
                "# Raw Source\n\nPreserved by base64 md legacy replace.\n",
              encoding: "utf8",
            },
          ],
        });

        const r3ImpKey = (
          await owner.createKey({
            name: "R3 Base64 Import Key",
            role: "admin",
            scopes: ["kb:read", "kb:write", "kb:admin"],
            allowedKbIds: [r3ImpKbId],
          })
        ).secretKey;
        const r3ImpDir = harness.tmpDir("okfkb-r3-b64-import-");
        const r3ImpJson = path.join(r3ImpDir, "b64-md-only.json");
        await writeFile(
          r3ImpJson,
          JSON.stringify({
            files: [
              {
                path: "concepts/b64-keep.md",
                content: Buffer.from(b64KeepMd, "utf8").toString("base64"),
                encoding: "base64",
              },
            ],
          }),
          "utf8",
        );
        const b64ImpRes = await runCliAsync(
          [
            "kb",
            "import",
            r3ImpJson,
            "--kb",
            r3ImpKbId,
            "--mode",
            "replace",
            "--json",
          ],
          r3ImpDir,
          cleanEnv({
            OKFKB_CONFIG_DIR: path.join(r3ImpDir, "cfg"),
            OKFKB_SERVER_URL: baseUrl,
            OKFKB_API_KEY: r3ImpKey,
            NO_COLOR: "1",
          }),
        );
        expect(b64ImpRes.exitCode).toBe(0);
        const b64Exported = new Map(
          recs((await owner.get(kb(r3ImpKbId, "/export/okf"))).files).map(
            (f) => [String(f.path), String(f.content ?? "")],
          ),
        );
        expect(b64Exported.get("concepts/b64-keep.md")).toBe(b64KeepMd);
        expect(b64Exported.has("concepts/b64-drop.md")).toBe(false);
        expect(b64Exported.get("references/keep-query.sql")).toBe(
          "SELECT 42;\n",
        );
        expect(b64Exported.has("raw/keep-source.md")).toBe(true);

        const r3CaseKbId = await mkKb(
          owner,
          "Wave 3 R3 Case-Only Replacement Rejection",
        );
        const fooMd = mdDoc(
          "Concept",
          "Lowercase Foo",
          "Committed lowercase concept.",
          "## Body\n\nCommitted as foo.md.",
        );
        await owner.post(kb(r3CaseKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [{ path: "foo.md", content: fooMd, encoding: "utf8" }],
        });
        const r3CaseHead = String(
          (await owner.get(kb(r3CaseKbId, "/export/okf"))).headSha,
        );

        await owner.post(
          kb(r3CaseKbId, "/bundle/push"),
          {
            expectedHeadSha: r3CaseHead,
            deletes: ["foo.md"],
            upserts: [{ path: "Foo.md", content: fooMd, encoding: "utf8" }],
          },
          400,
        );
        await owner.post(
          kb(r3CaseKbId, "/import/okf"),
          {
            mode: "replace",
            portable: true,
            files: [{ path: "Foo.md", content: fooMd, encoding: "utf8" }],
          },
          409,
        );
        await owner.post(
          kb(r3CaseKbId, "/import/okf"),
          {
            mode: "replace",
            files: [{ path: "Foo.md", content: fooMd, encoding: "utf8" }],
          },
          409,
        );
        const caseAfter = await owner.get(kb(r3CaseKbId, "/export/okf"));
        expect(caseAfter.headSha).toBe(r3CaseHead);
        const caseAfterPaths = recs(caseAfter.files).map((f) => String(f.path));
        expect(caseAfterPaths).toContain("foo.md");
        expect(caseAfterPaths).not.toContain("Foo.md");

        const r3LongKbId = await mkKb(
          owner,
          "Wave 3 R3 Overlong 250-Char Modify Delete",
        );
        const longLeaf = `${"a".repeat(247)}.md`;
        expect(Buffer.byteLength(longLeaf, "utf8")).toBe(250);
        const longRelPath = `concepts/${longLeaf}`;
        const longBaseMd = mdDoc(
          "Concept",
          "Overlong Filename Concept",
          "250-byte filename hitting modify_delete conflict.",
          "## Body\n\nBase content.",
        );
        const longLocalMd = `${longBaseMd}\nLocal unsynced modification.\n`;
        await owner.post(kb(r3LongKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: longRelPath, content: longBaseMd, encoding: "utf8" },
            {
              path: "concepts/keeper.md",
              content: mdDoc(
                "Concept",
                "Keeper",
                "Remains in KB after overlong file deletion.",
                "## Body\n\nKeeper.",
              ),
              encoding: "utf8",
            },
          ],
        });

        const longKey = (
          await owner.createKey({
            name: "R3 Long Pull Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [r3LongKbId],
          })
        ).secretKey;
        const longWorkDir = harness.tmpDir("okfkb-r3-long-pull-");
        const longSyncDir = path.join(longWorkDir, "sync");
        const longEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(longWorkDir, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: longKey,
          NO_COLOR: "1",
        });

        const longPull0 = await runCliAsync(
          ["bundle", "pull", longSyncDir, "--kb", r3LongKbId, "--json"],
          longWorkDir,
          longEnv,
        );
        expect(longPull0.exitCode).toBe(0);
        const longHead0 = String(
          asRecord(JSON.parse(longPull0.stdout)).headSha,
        );

        const longLocalAbs = path.join(longSyncDir, longRelPath);
        await writeFile(longLocalAbs, longLocalMd, "utf8");
        await owner.post(kb(r3LongKbId, "/bundle/push"), {
          expectedHeadSha: longHead0,
          upserts: [],
          deletes: [longRelPath],
        });

        const longDryPull = await runCliAsync(
          [
            "bundle",
            "pull",
            longSyncDir,
            "--kb",
            r3LongKbId,
            "--dry-run",
            "--json",
          ],
          longWorkDir,
          longEnv,
        );
        expect(longDryPull.exitCode).toBe(0);
        const dryConflict = recs(
          asRecord(JSON.parse(longDryPull.stdout)).conflicts,
        ).find((c) => c.kind === "modify_delete" && c.path === longRelPath);
        expect(dryConflict).toBeDefined();
        const expectedHash = createHash("sha256")
          .update(longRelPath)
          .digest("hex")
          .slice(0, 8);
        const drySidecar = String(dryConflict?.conflictPath ?? "");
        expect(drySidecar.startsWith(".okf/conflicts/")).toBe(true);
        expect(drySidecar.endsWith(`-${expectedHash}.deleted`)).toBe(true);
        expect(
          drySidecar
            .split("/")
            .every((seg) => Buffer.byteLength(seg, "utf8") <= 255),
        ).toBe(true);

        const longLivePull = await runCliAsync(
          ["bundle", "pull", longSyncDir, "--kb", r3LongKbId, "--json"],
          longWorkDir,
          longEnv,
        );
        expect(longLivePull.exitCode).toBe(1);
        expect(longLivePull.stderr).not.toContain("ENAMETOOLONG");
        const liveConflict = recs(
          asRecord(JSON.parse(longLivePull.stdout)).conflicts,
        ).find((c) => c.kind === "modify_delete" && c.path === longRelPath);
        expect(liveConflict?.conflictPath).toBe(drySidecar);
        const markerJson = asRecord(
          JSON.parse(
            await readFile(path.join(longSyncDir, drySidecar), "utf8"),
          ),
        );
        expect(markerJson.kind).toBe("modify_delete");
        expect(markerJson.path).toBe(longRelPath);
        expect(await readFile(longLocalAbs, "utf8")).toBe(longLocalMd);

        const longPullRepeat = await runCliAsync(
          ["bundle", "pull", longSyncDir, "--kb", r3LongKbId, "--json"],
          longWorkDir,
          longEnv,
        );
        expect(longPullRepeat.exitCode).toBe(1);
        expect(longPullRepeat.stderr).not.toContain("ENAMETOOLONG");
        const repeatConflict = recs(
          asRecord(JSON.parse(longPullRepeat.stdout)).conflicts,
        ).find((c) => c.kind === "modify_delete" && c.path === longRelPath);
        expect(repeatConflict?.conflictPath).toBe(drySidecar);
      },
    );

    test(
      "Wave 3 Round 4 regressions: canonical MCP paths, protected machine-verified finalization, dirty tracked draft preservation, UTF-16LE reindex, delete-only case collision, 100755 ITA rollback, and 273-byte conflict refresh",
      { timeout: 60_000 },
      async () => {
        const mcpToolError = async (
          client: ApiClient,
          name: string,
          args: Rec,
        ) => {
          const r = await client.mcp("tools/call", { name, arguments: args });
          expect(r.status).toBe(200);
          const res = asRecord(r.json?.result);
          expect(res.isError).toBe(true);
          return asRecord(
            JSON.parse(String(asRecord(asArray(res.content)[0]).text)),
          );
        };

        const r4PathKbId = await mkKb(owner, "Wave 3 R4 Canonical MCP Paths");
        const r4PathRun = await api.mcpTool("kb_begin", {
          kbId: r4PathKbId,
          mode: "incremental",
        });
        const r4PathSessionId = String(r4PathRun.sessionId);
        const badMcpPaths = [
          "./ concepts/foo.md",
          "concepts/ foo.md",
          ".hidden/secret.md",
          "concepts/.hidden.md",
        ];
        for (const badPath of badMcpPaths) {
          const planPageErr = await mcpToolError(api, "kb_submit_plan", {
            sessionId: r4PathSessionId,
            pages: [{ path: badPath, title: "Rejected Path" }],
          });
          expect(planPageErr.status).toBe(400);
          expect(planPageErr.error).toBe("bad_request");

          const planRemoveErr = await mcpToolError(api, "kb_submit_plan", {
            sessionId: r4PathSessionId,
            pages: [{ path: "concepts/valid-placeholder.md", title: "Valid" }],
            removePages: [badPath],
          });
          expect(planRemoveErr.status).toBe(400);
          expect(planRemoveErr.error).toBe("bad_request");

          const submitPageErr = await mcpToolError(api, "kb_submit_page", {
            sessionId: r4PathSessionId,
            page: badPath,
            markdown: mdDoc(
              "Concept",
              "Rejected Path",
              "Non-canonical or hidden MCP path must fail.",
              "## Body\n\nShould not write.",
            ),
          });
          expect(submitPageErr.status).toBe(400);
          expect(submitPageErr.error).toBe("bad_request");
        }
        const r4PathSt =
          runtime.kbService.storageManager.getKbStorage(r4PathKbId);
        expect(await r4PathSt.isWorkingTreeClean()).toBe(true);

        const r4ProtKbId = await mkKb(
          owner,
          "Wave 3 R4 Preserve Machine-Verified Protected Page",
        );
        const verifiedStablePath = "concepts/r4-machine-verified.md";
        const verifiedStableMd = `---\ntype: Concept\ntitle: Imported Machine Verified Stable\ndescription: Imported stable page with machine verification and no claim record.\nstatus: stable\ntags: archive\nverified:\n  - by: okf-kb/compiler\n    at: "2026-06-01T00:00:00Z"\n---\n\n# Imported Machine Verified Stable\n\n## Guarantee\n\nMachine verification metadata must remain verbatim across unrelated MCP finalization.\n`;
        await owner.post(kb(r4ProtKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: verifiedStablePath,
              content: verifiedStableMd,
              encoding: "utf8",
            },
          ],
        });
        await owner.patch(kb(r4ProtKbId), { protectStablePages: true });

        const r4ProtKey = (
          await owner.createKey({
            name: "R4 Protected Finalization Key",
            role: "admin",
            scopes: ["kb:read", "kb:write", "kb:admin"],
            allowedKbIds: [r4ProtKbId],
          })
        ).secretKey;
        const r4ProtApi = createClient(baseUrl, { token: r4ProtKey });
        expect(
          recs(
            (
              await r4ProtApi.mcpTool("kb_inspect_page_claims", {
                kbId: r4ProtKbId,
                page: verifiedStablePath,
              })
            ).claims,
          ),
        ).toHaveLength(0);

        const r4ProtSt =
          runtime.kbService.storageManager.getKbStorage(r4ProtKbId);
        const verifiedBefore = await r4ProtSt.read(verifiedStablePath);
        expect(verifiedBefore).toBe(verifiedStableMd);

        const r4ProtRun = await r4ProtApi.mcpTool("kb_begin", {
          kbId: r4ProtKbId,
          mode: "incremental",
        });
        const r4ProtSessionId = String(r4ProtRun.sessionId);
        const unrelatedPeerPath = "concepts/r4-unrelated-peer.md";
        await r4ProtApi.mcpTool("kb_submit_plan", {
          sessionId: r4ProtSessionId,
          pages: [{ path: unrelatedPeerPath, title: "R4 Unrelated Peer" }],
        });
        await r4ProtApi.mcpTool("kb_submit_page", {
          sessionId: r4ProtSessionId,
          page: unrelatedPeerPath,
          markdown: mdDoc(
            "Concept",
            "R4 Unrelated Peer",
            "Unrelated page finalized while protected verified page exists.",
            "## Details\n\nPeer page content.",
          ),
        });
        const r4ProtFinished = await r4ProtApi.mcpTool("kb_finish", {
          sessionId: r4ProtSessionId,
          summary: "Finalize unrelated peer without touching verified stable",
        });
        expect(r4ProtFinished.status).toBe("finished");

        const r4ProtCommitted = new Map(
          (await r4ProtSt.listCommittedTreeFiles()).files.map((f) => [
            f.path,
            f.text ?? "",
          ]),
        );
        expect(r4ProtCommitted.get(verifiedStablePath)).toBe(verifiedStableMd);
        expect(await pageMd(owner, r4ProtKbId, verifiedStablePath)).toBe(
          verifiedStableMd,
        );
        expect(r4ProtCommitted.get("concepts/index.md") ?? "").toContain(
          "r4-machine-verified.md",
        );
        expect(r4ProtCommitted.get("index.md") ?? "").toContain("concepts/");
        expect(r4ProtCommitted.has(unrelatedPeerPath)).toBe(true);

        const r4DirtyKbId = await mkKb(
          owner,
          "Wave 3 R4 Preserve Dirty Tracked Worktree Draft",
        );
        const trackedDraftPath = "concepts/tracked-draft.md";
        const committedTrackedMd = `---\ntype: Concept\ntitle: Tracked Draft\ndescription: Committed draft with machine verification that finalization would otherwise rewrite.\nstatus: draft\ntags: archive\nverified:\n  - by: okf-kb/compiler\n    at: "2026-06-01T00:00:00Z"\n---\n\n# Tracked Draft\n\n## Baseline\n\nCommitted HEAD content.\n`;
        await owner.post(kb(r4DirtyKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            {
              path: trackedDraftPath,
              content: committedTrackedMd,
              encoding: "utf8",
            },
          ],
        });
        const r4DirtySt =
          runtime.kbService.storageManager.getKbStorage(r4DirtyKbId);
        const trackedDraftAbs = path.join(r4DirtySt.rootDir, trackedDraftPath);
        const dirtyTrackedMd = `---\ntype: Concept\ntitle: Tracked Draft\ndescription: Pending local worktree edit outside extraPaths.\nstatus: draft\ntags: archive\n---\n\n# Tracked Draft\n\n## Pending Edit\n\nUnsaved worktree bytes r4DirtyTrackedDraftWorktree99 must survive unrelated kb_finish.\n`;
        await writeFile(trackedDraftAbs, dirtyTrackedMd, "utf8");

        const r4DirtyRun = await api.mcpTool("kb_begin", {
          kbId: r4DirtyKbId,
          mode: "incremental",
        });
        const r4DirtySessionId = String(r4DirtyRun.sessionId);
        const unrelatedDirtyBatchPath = "concepts/r4-unrelated-batch.md";
        await api.mcpTool("kb_submit_plan", {
          sessionId: r4DirtySessionId,
          pages: [
            { path: unrelatedDirtyBatchPath, title: "R4 Unrelated Batch" },
          ],
        });
        await api.mcpTool("kb_submit_page", {
          sessionId: r4DirtySessionId,
          page: unrelatedDirtyBatchPath,
          markdown: mdDoc(
            "Concept",
            "R4 Unrelated Batch",
            "Unrelated batch page committed while tracked draft is dirty.",
            "## Body\n\nCommitted cleanly.",
          ),
        });
        const r4DirtyFinished = await api.mcpTool("kb_finish", {
          sessionId: r4DirtySessionId,
          summary: "Finalize unrelated batch preserving dirty tracked draft",
        });
        expect(r4DirtyFinished.status).toBe("finished");
        expect(await readFile(trackedDraftAbs, "utf8")).toBe(dirtyTrackedMd);

        const r4DirtyCommitted = new Map(
          (await r4DirtySt.listCommittedTreeFiles()).files.map((f) => [
            f.path,
            f.text ?? "",
          ]),
        );
        expect(r4DirtyCommitted.get(trackedDraftPath)).toBe(committedTrackedMd);
        expect(r4DirtyCommitted.get("concepts/index.md") ?? "").toContain(
          "tracked-draft.md",
        );
        expect(r4DirtyCommitted.has(unrelatedDirtyBatchPath)).toBe(true);

        const r4Utf16KbId = await mkKb(
          owner,
          "Wave 3 R4 UTF-16LE NUL Reindex Resilience",
        );
        const validUtf8Path = "concepts/r4-utf8-valid.md";
        await seed(
          owner,
          r4Utf16KbId,
          validUtf8Path,
          mdDoc(
            "Concept",
            "Valid UTF-8 Concept",
            "Valid UTF-8 concept indexed alongside binary UTF-16LE markdown.",
            "## Content\n\nContains searchable token r4utf8validtok55.",
          ),
        );
        const utf16Head0 = String(
          (await owner.get(kb(r4Utf16KbId, "/export/okf"))).headSha,
        );
        const utf16BomBytes = Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from(
            "---\ntype: Concept\ntitle: UTF16 BOM\nstatus: draft\n---\n\n## Body\n\nUTF-16LE with BOM.\n",
            "utf16le",
          ),
        ]);
        const utf16NoBomBytes = Buffer.from(
          "---\ntype: Concept\ntitle: UTF16 No BOM\nstatus: draft\n---\n\n## Body\n\nUTF-16LE without BOM.\n",
          "utf16le",
        );
        const utf16RawBytes = Buffer.from(
          "# Raw UTF-16LE\n\nRaw markdown containing NUL bytes.\n",
          "utf16le",
        );
        expect(utf16BomBytes.includes(0)).toBe(true);
        expect(utf16NoBomBytes.includes(0)).toBe(true);
        expect(utf16RawBytes.includes(0)).toBe(true);

        const utf16PushRes = await owner.post(kb(r4Utf16KbId, "/bundle/push"), {
          expectedHeadSha: utf16Head0,
          upserts: [
            {
              path: "concepts/r4-utf16-bom.md",
              content: utf16BomBytes.toString("base64"),
              encoding: "base64",
            },
            {
              path: "concepts/r4-utf16-nobom.md",
              content: utf16NoBomBytes.toString("base64"),
              encoding: "base64",
            },
            {
              path: "raw/r4-utf16-raw.md",
              content: utf16RawBytes.toString("base64"),
              encoding: "base64",
            },
          ],
          deletes: [],
        });
        expect(utf16PushRes.upsertedCount).toBe(3);
        expect(String(utf16PushRes.headSha ?? "")).toMatch(
          /^[0-9a-f]{7,64}$/iu,
        );

        const utf16ReindexRes = await owner.post(
          kb(r4Utf16KbId, "/reindex"),
          {},
        );
        expect(utf16ReindexRes.pageCount).toBe(1);
        expect(Number(utf16ReindexRes.sectionCount)).toBeGreaterThan(0);
        expect(
          recs(
            (await owner.search(r4Utf16KbId, "r4utf8validtok55")).results,
          ).map((r) => String(r.page)),
        ).toContain(validUtf8Path);

        const badUtf8Path = "concepts/r5-invalid-utf8.md";
        const badUtf8Bytes = Buffer.concat([
          Buffer.from(
            "---\ntype: Concept\ntitle: Invalid UTF8 FF\ndescription: Raw 0xFF byte without NUL.\nstatus: draft\n---\n\n## Broken Byte\n\nr5badutf8fftok88 ",
            "utf8",
          ),
          Buffer.from([0xff]),
          Buffer.from(" tail.\n", "utf8"),
        ]);
        expect(badUtf8Bytes.includes(0)).toBe(false);
        const utf16Head1 = String(
          (await owner.get(kb(r4Utf16KbId, "/export/okf"))).headSha,
        );
        const badUtf8PushRes = await owner.post(
          kb(r4Utf16KbId, "/bundle/push"),
          {
            expectedHeadSha: utf16Head1,
            upserts: [
              {
                path: badUtf8Path,
                content: badUtf8Bytes.toString("base64"),
                encoding: "base64",
              },
            ],
            deletes: [],
          },
        );
        const badUtf8RevSha = String(badUtf8PushRes.headSha);
        const badUtf8ReindexRes = await owner.post(
          kb(r4Utf16KbId, "/reindex"),
          {},
        );
        expect(badUtf8ReindexRes.pageCount).toBe(1);
        expect(
          recs((await owner.search(r4Utf16KbId, "r5badutf8fftok88")).results),
        ).toHaveLength(0);

        await seed(
          owner,
          r4Utf16KbId,
          badUtf8Path,
          mdDoc(
            "Concept",
            "Valid Before Rollback",
            "Valid revision before rollback to raw 0xFF.",
            "## Active Section\n\nSearchable token r5validbeforerollback99.",
          ),
        );
        expect(
          recs(
            (await owner.search(r4Utf16KbId, "r5validbeforerollback99"))
              .results,
          ).map((r) => String(r.page)),
        ).toContain(badUtf8Path);

        await owner.post(kb(r4Utf16KbId, "/pages/rollback"), {
          path: badUtf8Path,
          revisionSha: badUtf8RevSha,
        });
        const r4Utf16St =
          runtime.kbService.storageManager.getKbStorage(r4Utf16KbId);
        expect(
          Buffer.compare(await r4Utf16St.readBytes(badUtf8Path), badUtf8Bytes),
        ).toBe(0);
        expect(
          recs(
            (await owner.search(r4Utf16KbId, "r5validbeforerollback99"))
              .results,
          ),
        ).toHaveLength(0);
        expect(
          recs((await owner.search(r4Utf16KbId, "r5badutf8fftok88")).results),
        ).toHaveLength(0);
        expect(
          recs(
            (
              await owner.post("/api/v1/search", {
                kbId: r4Utf16KbId,
                query: "\ufffd",
                mode: "exact",
              })
            ).results,
          ),
        ).toHaveLength(0);

        const r4Utf16KbRecord = await runtime.db.getKnowledgeBase(r4Utf16KbId);
        expect(r4Utf16KbRecord).not.toBeNull();
        expect(
          await runtime.kbService.indexer.indexPage(
            r4Utf16KbRecord!,
            badUtf8Path,
            badUtf8Bytes,
          ),
        ).toBe(0);
        expect(
          await runtime.kbService.indexer.indexPage(
            r4Utf16KbRecord!,
            badUtf8Path,
            "---\ntype: Concept\ntitle: Nul\n---\n\n## Sec\n\na\0b\n",
          ),
        ).toBe(0);

        const r5FsDir = harness.tmpDir("okfkb-r5-fs-invalid-utf8-");
        await mkdir(path.join(r5FsDir, "concepts"), { recursive: true });
        await mkdir(path.join(r5FsDir, "raw"), { recursive: true });
        await writeFile(
          path.join(r5FsDir, "concepts", "valid.md"),
          mdDoc(
            "Concept",
            "FS Valid Concept",
            "Valid UTF-8 concept for non-Git FsOkfStorage reindex.",
            "## Valid Section\n\nSearchable token r5fsvalidtok44.",
          ),
          "utf8",
        );
        await writeFile(
          path.join(r5FsDir, "concepts", "invalid-ff.md"),
          badUtf8Bytes,
        );
        await writeFile(
          path.join(r5FsDir, "raw", "invalid-ff.md"),
          Buffer.concat([
            Buffer.from("# Raw FF\n\nr5fsrawfftok44 ", "utf8"),
            Buffer.from([0xff]),
            Buffer.from("\n", "utf8"),
          ]),
        );
        const r5FsReindex =
          await runtime.kbService.indexer.reindexKnowledgeBase(
            r4Utf16KbRecord!,
            new FsOkfStorage(r5FsDir),
          );
        expect(r5FsReindex.pageCount).toBe(1);
        expect(r5FsReindex.sectionCount).toBe(1);
        expect(
          recs((await owner.search(r4Utf16KbId, "r5fsvalidtok44")).results).map(
            (r) => String(r.page),
          ),
        ).toEqual(["concepts/valid.md"]);
        expect(
          recs((await owner.search(r4Utf16KbId, "r5badutf8fftok88")).results),
        ).toHaveLength(0);
        expect(
          recs((await owner.search(r4Utf16KbId, "r5fsrawfftok44")).results),
        ).toHaveLength(0);
        expect(
          recs(
            (
              await owner.post("/api/v1/search", {
                kbId: r4Utf16KbId,
                query: "\ufffd",
                mode: "exact",
              })
            ).results,
          ),
        ).toHaveLength(0);

        const r4DelCaseKbId = await mkKb(
          owner,
          "Wave 3 R4 Delete-Only Case-Variant Collision",
        );
        const r4FooMd = mdDoc(
          "Concept",
          "Lowercase Foo Delete Guard",
          "Committed lowercase foo.md guarding against delete-only case-variant push.",
          "## Body\n\nCommitted as foo.md.",
        );
        await owner.post(kb(r4DelCaseKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [{ path: "foo.md", content: r4FooMd, encoding: "utf8" }],
        });
        const r4DelCaseHead = String(
          (await owner.get(kb(r4DelCaseKbId, "/export/okf"))).headSha,
        );

        const delCaseDry = await owner.post(
          kb(r4DelCaseKbId, "/bundle/push"),
          {
            expectedHeadSha: r4DelCaseHead,
            upserts: [],
            deletes: ["Foo.md"],
            dryRun: true,
          },
          409,
        );
        expect(asRecord(delCaseDry.error).code).toBe("conflict");

        const delCaseLive = await owner.post(
          kb(r4DelCaseKbId, "/bundle/push"),
          {
            expectedHeadSha: r4DelCaseHead,
            upserts: [],
            deletes: ["Foo.md"],
            dryRun: false,
          },
          409,
        );
        expect(asRecord(delCaseLive.error).code).toBe("conflict");

        const delCaseAfter = await owner.get(kb(r4DelCaseKbId, "/export/okf"));
        expect(delCaseAfter.headSha).toBe(r4DelCaseHead);
        expect(recs(delCaseAfter.files).map((f) => String(f.path))).toContain(
          "foo.md",
        );

        const r4ItaKbId = await mkKb(
          owner,
          "Wave 3 R4 Executable 100755 ITA Rollback",
        );
        await seed(
          owner,
          r4ItaKbId,
          "concepts/r4-ita-anchor.md",
          mdDoc(
            "Concept",
            "R4 ITA Anchor",
            "Anchor commit for executable intent-to-add rollback verification.",
            "## Body\n\nAnchor.",
          ),
        );
        const r4ItaSt =
          runtime.kbService.storageManager.getKbStorage(r4ItaKbId);
        const r4Git = (args: string[]) => {
          const res = Bun.spawnSync(["git", ...args], {
            cwd: r4ItaSt.rootDir,
            stdout: "pipe",
            stderr: "pipe",
          });
          expect(res.exitCode).toBe(0);
          return new TextDecoder().decode(res.stdout);
        };
        const parseStage = (out: string) => {
          const firstLine = out.split(/\r?\n/u)[0] ?? "";
          const m = /^(\d{6})\s+([0-9a-f]{40,64})\s+(\d)\t/u.exec(firstLine);
          const flags = Number.parseInt(
            /\bflags:\s*(?:0x)?([0-9a-f]+)/iu.exec(out)?.[1] ?? "0",
            16,
          );
          return { mode: m?.[1] ?? "", oid: m?.[2] ?? "", flags };
        };

        const execItaRel = "scripts/r4-exec-ita.sh";
        const execItaAbs = path.join(r4ItaSt.rootDir, execItaRel);
        const execItaBody = "#!/bin/sh\necho r4-exec-ita\n";
        await mkdir(path.dirname(execItaAbs), { recursive: true });
        await writeFile(execItaAbs, execItaBody, "utf8");
        r4Git(["add", "-N", "--chmod=+x", "--", execItaRel]);
        const execBefore = parseStage(
          r4Git(["ls-files", "--stage", "--debug", "--", execItaRel]),
        );
        expect(execBefore.mode).toBe("100755");
        expect(execBefore.oid).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        expect((execBefore.flags & 0x20000000) !== 0).toBe(true);

        const execItaErr = await r4ItaSt
          .runBatch("Failing batch touching 100755 ITA", async (fs) => {
            await fs.write(execItaRel, "#!/bin/sh\necho mutated\n");
            throw new Error("abort-r4-exec-ita");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(execItaErr instanceof Error).toBe(true);
        expect(String(execItaErr)).toContain("abort-r4-exec-ita");
        expect(await readFile(execItaAbs, "utf8")).toBe(execItaBody);
        const execAfter = parseStage(
          r4Git(["ls-files", "--stage", "--debug", "--", execItaRel]),
        );
        expect(execAfter.mode).toBe("100755");
        expect(execAfter.oid).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        expect((execAfter.flags & 0x20000000) !== 0).toBe(true);

        const delExecItaRel = "scripts/r4-deleted-exec-ita.sh";
        const delExecItaAbs = path.join(r4ItaSt.rootDir, delExecItaRel);
        await writeFile(delExecItaAbs, "#!/bin/sh\necho removed\n", "utf8");
        r4Git(["add", "-N", "--chmod=+x", "--", delExecItaRel]);
        await rm(delExecItaAbs);
        const delExecBefore = parseStage(
          r4Git(["ls-files", "--stage", "--debug", "--", delExecItaRel]),
        );
        expect(delExecBefore.mode).toBe("100755");
        expect((delExecBefore.flags & 0x20000000) !== 0).toBe(true);

        const delExecErr = await r4ItaSt
          .runBatch("Failing batch touching deleted 100755 ITA", async (fs) => {
            await fs.write(delExecItaRel, "#!/bin/sh\necho recreated\n");
            throw new Error("abort-r4-deleted-exec-ita");
          })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(delExecErr instanceof Error).toBe(true);
        expect(String(delExecErr)).toContain("abort-r4-deleted-exec-ita");
        expect(
          await stat(delExecItaAbs).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
        const delExecAfter = parseStage(
          r4Git(["ls-files", "--stage", "--debug", "--", delExecItaRel]),
        );
        expect(delExecAfter.mode).toBe("100755");
        expect(delExecAfter.oid).toBe(
          "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
        );
        expect((delExecAfter.flags & 0x20000000) !== 0).toBe(true);

        const r4OverlongKbId = await mkKb(
          owner,
          "Wave 3 R4 Overlong 273-Byte Conflict Refresh",
        );
        const overlongLeaf = `${"中".repeat(90)}.md`;
        expect(Buffer.byteLength(overlongLeaf, "utf8")).toBe(273);
        const overlongRelPath = `concepts/${overlongLeaf}`;
        const overlongV1Md = mdDoc(
          "Concept",
          "Overlong 273B Conflict",
          "Base version for 273-byte recorded conflict marker refresh.",
          "## Body\n\nRemote V1 content.",
        );
        const overlongV2Md = mdDoc(
          "Concept",
          "Overlong 273B Conflict",
          "Remote V2 update triggering conflict refresh.",
          "## Body\n\nRemote V2 content.",
        );
        const overlongV3Md = mdDoc(
          "Concept",
          "Overlong 273B Conflict",
          "Remote V3 update verifying single hashed fallback reuse.",
          "## Body\n\nRemote V3 content.",
        );
        const overlongLocalEditMd = mdDoc(
          "Concept",
          "Overlong 273B Conflict",
          "Local unsynced edit for modify_modify refresh check.",
          "## Body\n\nLocal modified content.",
        );
        await owner.post(kb(r4OverlongKbId, "/import/okf"), {
          mode: "merge",
          portable: true,
          files: [
            { path: overlongRelPath, content: overlongV1Md, encoding: "utf8" },
          ],
        });

        const overlongKey = (
          await owner.createKey({
            name: "R4 Overlong Pull Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
            allowedKbIds: [r4OverlongKbId],
          })
        ).secretKey;
        const overlongWorkDir = harness.tmpDir("okfkb-r4-overlong-pull-");
        const overlongSyncDir = path.join(overlongWorkDir, "sync");
        const overlongEnv = cleanEnv({
          OKFKB_CONFIG_DIR: path.join(overlongWorkDir, "cfg"),
          OKFKB_SERVER_URL: baseUrl,
          OKFKB_API_KEY: overlongKey,
          NO_COLOR: "1",
        });

        const overlongPull0 = await runCliAsync(
          ["bundle", "pull", overlongSyncDir, "--kb", r4OverlongKbId, "--json"],
          overlongWorkDir,
          overlongEnv,
        );
        expect(overlongPull0.exitCode).toBe(0);
        const overlongHead0 = String(
          asRecord(JSON.parse(overlongPull0.stdout)).headSha,
        );

        const syncStatePath = path.join(
          overlongSyncDir,
          ".okf",
          "sync-state.json",
        );
        const syncState0 = asRecord(
          JSON.parse(await readFile(syncStatePath, "utf8")),
        );
        const v1Sha = createHash("sha256")
          .update(overlongV1Md, "utf8")
          .digest("hex");
        const v2Sha = createHash("sha256")
          .update(overlongV2Md, "utf8")
          .digest("hex");
        const v3Sha = createHash("sha256")
          .update(overlongV3Md, "utf8")
          .digest("hex");
        const overlongConflictPath = `.okf/conflicts/${overlongRelPath}`;
        const overlongConflictAbs = path.join(
          overlongSyncDir,
          overlongConflictPath,
        );
        const staleMarkerBytes = "STALE_273_BYTE_CONFLICT_MARKER\n";
        await mkdir(path.dirname(overlongConflictAbs), { recursive: true });
        await writeFile(overlongConflictAbs, staleMarkerBytes, "utf8");
        await chmod(overlongConflictAbs, 0o444);

        await writeFile(
          syncStatePath,
          `${JSON.stringify(
            {
              ...syncState0,
              conflicts: {
                [overlongRelPath]: {
                  kind: "modify_modify",
                  conflictPath: overlongConflictPath,
                  baseSha256: v1Sha,
                  localSha256: v1Sha,
                  remoteSha256: v1Sha,
                  remoteEncoding: "utf8",
                },
              },
            },
            null,
            2,
          )}\n`,
          "utf8",
        );

        const pushV2 = await owner.post(kb(r4OverlongKbId, "/bundle/push"), {
          expectedHeadSha: overlongHead0,
          upserts: [
            { path: overlongRelPath, content: overlongV2Md, encoding: "utf8" },
          ],
          deletes: [],
        });
        const overlongHead1 = String(pushV2.headSha);
        const expectedOverlongHash = createHash("sha256")
          .update(overlongRelPath)
          .digest("hex")
          .slice(0, 8);

        const overlongDry = await runCliAsync(
          [
            "bundle",
            "pull",
            overlongSyncDir,
            "--kb",
            r4OverlongKbId,
            "--dry-run",
            "--json",
          ],
          overlongWorkDir,
          overlongEnv,
        );
        expect(overlongDry.exitCode).toBe(0);
        expect(overlongDry.stderr).toBe("");
        const dryConflicts = recs(
          asRecord(JSON.parse(overlongDry.stdout)).conflicts,
        );
        const dryValidFallbacks = dryConflicts.filter((c) => {
          const cp = String(c.conflictPath ?? "");
          return (
            c.path === overlongRelPath &&
            cp.split("/").every((seg) => Buffer.byteLength(seg, "utf8") <= 255)
          );
        });
        expect(dryValidFallbacks).toHaveLength(1);
        const hashedFallbackPath = String(dryValidFallbacks[0]!.conflictPath);
        expect(hashedFallbackPath.startsWith(".okf/conflicts/")).toBe(true);
        expect(
          hashedFallbackPath.endsWith(`-${expectedOverlongHash}.remote`),
        ).toBe(true);
        expect(dryValidFallbacks[0]!.remoteSha256).toBe(v2Sha);
        const dryReadonlyOverlong = dryConflicts.find(
          (c) => c.conflictPath === overlongConflictPath,
        );
        expect(dryReadonlyOverlong?.remoteSha256).toBe(v1Sha);
        expect(
          await stat(path.join(overlongSyncDir, hashedFallbackPath)).then(
            () => true,
            () => false,
          ),
        ).toBe(false);

        const overlongLive1 = await runCliAsync(
          ["bundle", "pull", overlongSyncDir, "--kb", r4OverlongKbId, "--json"],
          overlongWorkDir,
          overlongEnv,
        );
        expect(overlongLive1.exitCode).toBe(1);
        expect(overlongLive1.stderr).not.toContain("ENAMETOOLONG");
        expect(overlongLive1.stderr).not.toContain("EACCES");
        expect(
          await readFile(
            path.join(overlongSyncDir, hashedFallbackPath),
            "utf8",
          ),
        ).toBe(overlongV2Md);
        expect(await readFile(overlongConflictAbs, "utf8")).toBe(
          staleMarkerBytes,
        );
        const stateAfterLive1 = asRecord(
          JSON.parse(await readFile(syncStatePath, "utf8")),
        );
        const savedConflict1 = asRecord(
          asRecord(stateAfterLive1.conflicts)[overlongRelPath],
        );
        expect(savedConflict1.conflictPath).toBe(hashedFallbackPath);
        expect(savedConflict1.remoteSha256).toBe(v2Sha);
        const conflictRootEntries1 = (
          await readdir(path.join(overlongSyncDir, ".okf", "conflicts"))
        ).sort();
        expect(conflictRootEntries1).toEqual([
          "concepts",
          path.basename(hashedFallbackPath),
        ]);

        await writeFile(
          path.join(overlongSyncDir, overlongRelPath),
          overlongLocalEditMd,
          "utf8",
        );
        await owner.post(kb(r4OverlongKbId, "/bundle/push"), {
          expectedHeadSha: overlongHead1,
          upserts: [
            { path: overlongRelPath, content: overlongV3Md, encoding: "utf8" },
          ],
          deletes: [],
        });
        const overlongLive2 = await runCliAsync(
          ["bundle", "pull", overlongSyncDir, "--kb", r4OverlongKbId, "--json"],
          overlongWorkDir,
          overlongEnv,
        );
        expect(overlongLive2.exitCode).toBe(1);
        expect(overlongLive2.stderr).not.toContain("ENAMETOOLONG");
        expect(overlongLive2.stderr).not.toContain("EACCES");
        expect(
          await readFile(
            path.join(overlongSyncDir, hashedFallbackPath),
            "utf8",
          ),
        ).toBe(overlongV3Md);
        expect(await readFile(overlongConflictAbs, "utf8")).toBe(
          staleMarkerBytes,
        );
        const stateAfterLive2 = asRecord(
          JSON.parse(await readFile(syncStatePath, "utf8")),
        );
        expect(
          asRecord(asRecord(stateAfterLive2.conflicts)[overlongRelPath])
            .conflictPath,
        ).toBe(hashedFallbackPath);
        expect(
          asRecord(asRecord(stateAfterLive2.conflicts)[overlongRelPath])
            .remoteSha256,
        ).toBe(v3Sha);
        expect(
          (
            await readdir(path.join(overlongSyncDir, ".okf", "conflicts"))
          ).sort(),
        ).toEqual(["concepts", path.basename(hashedFallbackPath)]);
        await chmod(overlongConflictAbs, 0o644);
      },
    );
  },
);
