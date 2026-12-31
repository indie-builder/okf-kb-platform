import { afterAll, afterEach, beforeAll, describe, expect, test } from "e2e";
import { createHmac } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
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
  REPO_ROOT,
  runCliAsync,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-coding-agent-strong-secret-0123456789abcdef";
const WS = "/api/v1/workspaces/ws-default";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const ALL_TOOLS =
  "kb_ask kb_attest_computation kb_begin kb_benchmark_run kb_benchmark_runs kb_business_graph kb_check_diff kb_check_duplicate kb_compile kb_compile_scenario kb_compile_status kb_context kb_create kb_eval_generate kb_eval_run kb_eval_suites kb_evaluate_scenarios kb_fact_sweep kb_finish kb_impact_analysis kb_ingest_source kb_inspect_page_claims kb_ledger_get kb_ledger_open kb_ledger_record kb_list_computations kb_list_connector_plugins kb_list_faqs kb_list_kbs kb_list_proposals kb_list_requests kb_list_scenarios kb_list_workspaces kb_migrate_v03 kb_next_page kb_proposal_rebase kb_propose_page kb_pull_patterns kb_read kb_read_batch kb_read_evidence kb_request_knowledge kb_review_proposal kb_save_domain kb_save_scenario kb_scenario_audit kb_scenario_runs kb_search kb_share_pattern kb_submit_page kb_submit_plan kb_sync_browse kb_sync_delete kb_sync_list kb_sync_logs kb_sync_provision kb_sync_provision_status kb_sync_run kb_sync_test kb_sync_upsert kb_verify_page".split(
    " ",
  );
const ALL_TPLS =
  "okf://kbs/{kbId}/claims/{+path} okf://kbs/{kbId}/graph okf://kbs/{kbId}/index okf://kbs/{kbId}/pages/{+path}".split(
    " ",
  );
const ALL_PROMPTS =
  "kb-debug-trace kb-orient-task kb-review-diff kb-update-docs okf_distill_session".split(
    " ",
  );

const mkKb = (c: ApiClient, name: string, mode = "code", language = "zh-CN") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { message: `Seed ${p}` });
const pageMd = async (c: ApiClient, id: string, p: string) =>
  String(asRecord((await c.getPage(id, p)).page).markdown);
const has = (v: unknown, fn: (r: Rec) => boolean) => recs(v).some(fn);
const askFb = (c: ApiClient, kbId: string, question: string, ex: Rec = {}) =>
  c.post("/api/v1/ask", {
    kbId,
    question,
    mode: "fallback",
    stream: false,
    ...ex,
  });
const prop = (
  c: ApiClient,
  id: string,
  p: string,
  markdown: string,
  summary: string,
  ex: Rec = {},
  code = 201,
) => c.post(kb(id, "/proposals"), { path: p, markdown, summary, ...ex }, code);
const cliOk = async (
  args: string[],
  cwd: string,
  env: Record<string, string>,
) => {
  const r = await runCliAsync(args, cwd, env);
  expect(r.exitCode).toBe(0);
  return r;
};
const cliJson = async (
  args: string[],
  cwd: string,
  env: Record<string, string>,
) => JSON.parse((await cliOk(args, cwd, env)).stdout) as Rec;

function authMd(
  o: {
    status?: "draft" | "stable";
    extraNote?: string;
    includeBrokenLink?: boolean;
  } = {},
) {
  const detail = Array.from(
    { length: 12 },
    (_, i) =>
      `Validation rule ${i + 1}: verify HMAC-SHA256 signature, issuer claim, and expiration skew window before granting token access.`,
  ).join(" ");
  const broken = o.includeBrokenLink
    ? "\nSee also [Missing Runbook](../runbooks/does-not-exist.md).\n"
    : "";
  const extra = o.extraNote ? `\n${o.extraNote}\n` : "";
  return `---\ntype: 架构设计\ntitle: Authentication Flow\ndescription: Token validation, session lifecycle, and rotation contracts.\nstatus: ${o.status ?? "stable"}\nsources:\n  - resource: repo://src/auth.ts\n---\n\n# Authentication Flow\n\nPrimary authentication architecture covering JWT issuance and verification.\nSee [Signing Secret Rollover](../runbooks/key-rollover.md) for key rollover steps.${broken}${extra}\n## Token Validation\n\nThe token validator in \`src/auth.ts\` verifies HMAC-SHA256 signatures and rejects expired tokens.\n${detail}\n\n## Session Lifecycle\n\nActive sessions bind user identity to scoped workspaces and refresh cookies on sliding expiration.\n${detail}\n`;
}

const rolloverMd = () =>
  mdDoc(
    "运维手册",
    "Signing Secret Rollover",
    "Operational steps for rotating signing secrets without downtime.",
    `## Rollover Steps\n\nGenerate a new signing secret, enable dual-key verification, and retire the previous key after TTL expiry.\n${Array.from({ length: 10 }, (_, i) => `Rollover step ${i + 1}: publish secondary signing secret, drain prior sessions, and verify audit log entries.`).join(" ")}\n\n## Recovery\n\nIf verification spikes fail after rollover, immediately restore the previous active secret key.`,
    "draft",
  );
const billingMd = () =>
  mdDoc(
    "业务概念",
    "Billing Token Accounting",
    "Metered token billing and authentication quota ledger.",
    "## Token Metering\n\nThis billing ledger tracks token usage, authentication quota alerts, and invoice reconciliation across workspaces.\nToken validation errors are recorded as zero-cost events in the billing stream.",
    "draft",
  );
const redisCacheMd = () =>
  mdDoc(
    "架构设计",
    "Redis Cache Layer",
    "Distributed redis cache and TTL eviction policy.",
    "## Eviction Policy\n\nRedis cache entries expire using sliding TTL windows and memoized lookups to protect backend storage.",
  );

describe(
  "Coding-Agent Capabilities E2E (Wave A + Wave B + Wave C + Wave D)",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let runtime!: ServerRuntime;
    let baseUrl = "",
      kbAOnlyKey = "",
      kbAId = "",
      kbBId = "",
      docSourceId = "",
      authClaimId = "",
      legacyClaimId = "";
    let anon!: ApiClient,
      owner!: ApiClient,
      full!: ApiClient,
      kbAOnly!: ApiClient;
    let prevAllowLocalGit: string | undefined;

    const authPage = "architecture/auth-flow.md",
      runbookPage = "runbooks/key-rollover.md";
    const billingPage = "concepts/billing-ledger.md",
      isolatedPage = "architecture/isolated-secret.md";

    beforeAll(async () => {
      prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
      process.env.ALLOW_LOCAL_GIT_PATHS = "true";
      const sampleRepo = harness.initGitRepo(
        "okfkb-coding-agent-repo-",
        {
          "src/auth.ts": `${Array.from({ length: 30 }, (_, i) => `export const authLine${i + 1} = "verify-hmac-sha256-line-${i + 1}";`).join("\n")}\n`,
          "src/legacy-session.ts": `${Array.from({ length: 12 }, (_, i) => `export const legacyLine${i + 1} = "cookie-fallback-${i + 1}";`).join("\n")}\n`,
        },
        "Seed sample repo",
      );

      const b = await harness.boot("okfkb-coding-agent-e2e-", {
        API_KEY_SECRET: PROD_SECRET,
      });
      runtime = b.runtime;
      baseUrl = b.baseUrl;
      anon = b.client;
      owner = (
        await b.setupOwner(
          "owner@coding-agent.test",
          "Platform Owner",
          "OwnerPassword123!",
          "Coding Agent Workspace",
          "10.0.0.2",
        )
      ).client;

      kbAId = await mkKb(owner, "Core Platform KB", "code");
      kbBId = await mkKb(owner, "Restricted Security KB", "docs");
      full = createClient(baseUrl, {
        token: (
          await owner.createKey({
            name: "Full Coding Agent Key",
            role: "admin",
            scopes: ["kb:read", "kb:write", "kb:admin"],
          })
        ).secretKey,
      });
      kbAOnlyKey = (
        await owner.createKey({
          name: "KB-A Only Agent Key",
          role: "editor",
          scopes: ["kb:read", "kb:write", "kb:compile"],
          allowedKbIds: [kbAId],
        })
      ).secretKey;
      kbAOnly = createClient(baseUrl, { token: kbAOnlyKey });

      await seed(owner, kbAId, authPage, authMd({ status: "stable" }));
      await seed(owner, kbAId, runbookPage, rolloverMd());
      await seed(owner, kbAId, billingPage, billingMd());
      await seed(
        owner,
        kbBId,
        isolatedPage,
        mdDoc(
          "架构设计",
          "Isolated Secret Spec",
          "Restricted architecture page in KB B.",
          "## Secret Handling\n\nOnly principals allowed on KB B can read this token specification.",
        ),
      );

      docSourceId = await owner.uploadSource(
        kbAId,
        "auth-spec.txt",
        "Line 1: HMAC-SHA256 signatures must validate issuer and expiry.\nLine 2: Refresh tokens rotate on every renewal.\nLine 3: Audit logs capture every key rollover.\n",
        "text/plain",
      );
      await owner.post(
        kb(kbAId, "/sources"),
        { type: "git", name: "core-service-repo", uri: sampleRepo },
        201,
      );

      const claims = recs(
        (
          await owner.post(kb(kbAId, "/pages/claims"), {
            path: authPage,
            operations: [
              {
                op: "add",
                statement:
                  "Token validator verifies HMAC-SHA256 signatures within src/auth.ts lines 10-25.",
                evidence: [{ resource: "repo://src/auth.ts#L10-L25" }],
              },
              {
                op: "add",
                statement:
                  "Legacy session fallback reads cookie state from src/legacy-session.ts lines 1-10.",
                evidence: [{ resource: "repo://src/legacy-session.ts#L1-L10" }],
              },
            ],
          })
        ).claims,
      );
      authClaimId = String(
        claims.find((c) => String(c.statement).includes("HMAC-SHA256"))?.id ??
          "",
      );
      legacyClaimId = String(
        claims.find((c) => String(c.statement).includes("Legacy session"))
          ?.id ?? "",
      );
      expect(authClaimId.length).toBeGreaterThan(0);
      expect(legacyClaimId.length).toBeGreaterThan(0);
      harness.markSharedBoots();
    });

    afterEach(() => harness.cleanupTestBoots());

    afterAll(async () => {
      if (prevAllowLocalGit === undefined)
        delete process.env.ALLOW_LOCAL_GIT_PATHS;
      else process.env.ALLOW_LOCAL_GIT_PATHS = prevAllowLocalGit;
      await harness.cleanup();
    });

    test("POST /api/v1/read/batch returns multi-page content, enforces maxTokens truncation, and isolates allowedKbIds", async () => {
      const fb = await kbAOnly.post("/api/v1/read/batch", {
        items: [
          {
            kbId: kbAId,
            page: authPage,
            sections: ["token-validation"],
            includeProvenance: true,
          },
          { kbId: kbAId, page: runbookPage },
          { kbId: kbAId, page: billingPage },
        ],
        maxTokens: 12_000,
      });
      const items = recs(fb.items);
      expect(items.length).toBeGreaterThanOrEqual(3);
      expect(Number(fb.totalTokens)).toBeGreaterThan(0);
      expect(fb.truncated).toBe(false);
      expect(fb.omittedCount).toBe(0);
      expect(
        asArray(items.find((e) => e.page === authPage)?.claims).length,
      ).toBeGreaterThanOrEqual(1);

      const tight = await kbAOnly.post("/api/v1/read/batch", {
        items: [
          { kbId: kbAId, page: authPage },
          { kbId: kbAId, page: runbookPage },
          { kbId: kbAId, page: billingPage },
        ],
        maxTokens: 220,
      });
      expect(Number(tight.totalTokens)).toBeLessThanOrEqual(220);
      expect(tight.truncated).toBe(true);
      expect(
        Number(tight.omittedCount) > 0 ||
          recs(tight.items).some((i) => i.truncated === true),
      ).toBe(true);
      await kbAOnly.go("POST", "/api/v1/read/batch", 403, {
        items: [{ kbId: kbBId, page: isolatedPage }],
      });
    });

    test("POST /api/v1/context/pack ranks file_match above search_match, includes 1-hop neighbors, respects maxTokens, and enforces allowedKbIds", async () => {
      const pack = await kbAOnly.post("/api/v1/context/pack", {
        kbId: kbAId,
        query: "token billing authentication",
        activeFiles: ["src/auth.ts"],
        maxTokens: 6000,
        includeGraphNeighbors: true,
        includeProvenance: true,
      });
      const matched = recs(pack.matchedPages);
      expect(matched.length).toBeGreaterThanOrEqual(2);
      expect(matched[0]?.page).toBe(authPage);
      expect(matched[0]?.reason).toBe("file_match");
      const lexIdx = matched.findIndex((e) => e.page === billingPage);
      expect(lexIdx).toBeGreaterThan(0);
      expect(matched[lexIdx]?.reason).toBe("search_match");
      expect(
        matched.some((e) => e.page === runbookPage) ||
          recs(pack.neighborPages).some((e) => e.page === runbookPage),
      ).toBe(true);
      expect(String(pack.packedMarkdown)).toContain("Authentication Flow");

      const diffP = await kbAOnly.post("/api/v1/context/pack", {
        kbId: kbAId,
        query: "token",
        includeGraphNeighbors: true,
        maxTokens: 300,
        gitDiff:
          "diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -12,4 +12,4 @@\n-  return verifyOld(token);\n+  return verifyHmac(token);",
      });
      const bud = asRecord(diffP.budget),
        dm = recs(diffP.matchedPages);
      expect(Number(bud.maxTokens)).toBe(300);
      expect(Number(bud.usedTokens)).toBeLessThanOrEqual(300);
      expect(dm[0]?.page).toBe(authPage);
      expect(dm[0]?.reason).toBe("file_match");
      await kbAOnly.go("POST", "/api/v1/context/pack", 403, {
        kbId: kbBId,
        query: "token",
      });
    });

    test("Full MCP protocol over /mcp: 61 tools, 4 resource templates, 5 prompts, and unauthorized KB rejection", async () => {
      expect(await kbAOnly.mcpNames("tools/list", "tools", "name")).toEqual(
        ALL_TOOLS,
      );
      const rb = await kbAOnly.mcpTool("kb_read_batch", {
        items: [
          { kbId: kbAId, page: authPage, sections: ["token-validation"] },
          { kbId: kbAId, page: billingPage },
        ],
        maxTokens: 4000,
      });
      expect(asArray(rb.items).length).toBeGreaterThanOrEqual(2);
      const ctx = await kbAOnly.mcpTool("kb_context", {
        kbId: kbAId,
        query: "token",
        activeFiles: ["src/auth.ts"],
        maxTokens: 2000,
      });
      expect(String(ctx.packedMarkdown)).toContain("Authentication Flow");

      const pr = await kbAOnly.mcpTool("kb_propose_page", {
        kbId: kbAId,
        path: runbookPage,
        markdown: `${rolloverMd()}\n## Verification\n\nVerify active key metrics after rollover.\n`,
        summary: "Add post-rotation verification section via MCP",
      });
      const mcpProp = asRecord(pr.proposal);
      expect(mcpProp.status).toBe("open");
      expect(String(mcpProp.diffText)).toContain("+## Verification");
      expect(
        recs(
          (
            await kbAOnly.mcpTool("kb_list_proposals", {
              kbId: kbAId,
              status: "open",
            })
          ).items,
        ).some((i) => i.id === mcpProp.id),
      ).toBe(true);

      const cd = await kbAOnly.mcpTool("kb_check_diff", {
        kbId: kbAId,
        gitDiff:
          "diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -15,3 +15,3 @@\n-  validateOld();\n+  validateNew();",
        includePrompt: true,
      });
      expect(cd.hasDrift).toBe(true);
      expect(String(cd.repairPrompt ?? "").length).toBeGreaterThan(20);

      expect(
        await kbAOnly.mcpNames(
          "resources/templates/list",
          "resourceTemplates",
          "uriTemplate",
        ),
      ).toEqual(ALL_TPLS);
      for (const [uri, sub] of [
        [`okf://kbs/${kbAId}/index`, "architecture/"],
        [`okf://kbs/${kbAId}/pages/${authPage}`, "# Authentication Flow"],
        [`okf://kbs/${kbAId}/graph`, "architecture/auth-flow"],
        [`okf://kbs/${kbAId}/claims/${authPage}`, authClaimId],
      ] as const) {
        const r = await kbAOnly.mcp("resources/read", { uri });
        expect(r.status).toBe(200);
        const cs = recs(asRecord(r.json?.result).contents);
        expect(cs).toHaveLength(1);
        expect(String(cs[0]?.text)).toContain(sub);
      }

      const den = await kbAOnly.mcp("resources/read", {
        uri: `okf://kbs/${kbBId}/pages/${isolatedPage}`,
      });
      expect(den.status).toBe(200);
      expect(den.json?.error).toBeDefined();

      expect(await kbAOnly.mcpNames("prompts/list", "prompts", "name")).toEqual(
        ALL_PROMPTS,
      );
      for (const call of [
        {
          name: "kb-orient-task",
          arguments: { task: "Refactor token validator", kbId: kbAId },
        },
        {
          name: "kb-review-diff",
          arguments: {
            diff: "diff --git a/src/auth.ts b/src/auth.ts",
            kbId: kbAId,
          },
        },
        {
          name: "kb-debug-trace",
          arguments: { symptom: "401 token signature mismatch", kbId: kbAId },
        },
        {
          name: "kb-update-docs",
          arguments: {
            summary: "Update token skew window to 60s",
            changedFiles: "src/auth.ts",
            kbId: kbAId,
          },
        },
        {
          name: "okf_distill_session",
          arguments: {
            kbId: kbAId,
            topic: "Token Rotation Policy",
            findingsSummary: "Session tokens now rotate on every refresh.",
          },
        },
      ]) {
        const g = await kbAOnly.mcp("prompts/get", call);
        expect(g.status).toBe(200);
        const text = String(
          asRecord(recs(asRecord(g.json?.result).messages)[0]?.content).text ??
            "",
        );
        expect(text.length).toBeGreaterThan(40);
        if (call.name === "okf_distill_session") {
          expect(text).toContain("kb_check_duplicate");
          expect(text).toContain("kb_propose_page");
        }
      }
    });

    test("Proposal approval flow, stable page protection, rejection, conflict detection, and force override", async () => {
      expect(
        asRecord(
          (await owner.patch(kb(kbAId), { protectStablePages: true })).kb,
        ).protectStablePages,
      ).toBe(true);
      const blk = await full.put(
        kb(kbAId, "/pages/content"),
        {
          path: authPage,
          markdown: authMd({
            status: "stable",
            extraNote: "Direct overwrite attempt by API key.",
          }),
        },
        409,
      );
      expect(asRecord(blk.error).code).toBe("proposal_required");

      const pAR = await prop(
        full,
        kbAId,
        authPage,
        authMd({
          status: "stable",
          extraNote: "Proposal A: draft note with broken link.",
          includeBrokenLink: true,
        }),
        "Proposal A to test lint warnings and rejection",
        {
          claimOps: [
            {
              op: "add",
              statement: "HMAC-SHA256 signatures validate issuer and expiry.",
              evidence: [{ resource: `doc://${docSourceId}#L1-L2` }],
            },
          ],
        },
      );
      const pA = asRecord(pAR.proposal),
        pAId = String(pA.id);
      expect(pA.status).toBe("open");
      expect(String(pA.diffText)).toContain("+Proposal A: draft note");
      expect(recs(pA.lintWarnings).some((w) => w.code === "broken_link")).toBe(
        true,
      );
      expect(
        Number(asRecord(pA.preflightSummary).totalClaims),
      ).toBeGreaterThanOrEqual(3);
      expect(Number(asRecord(pA.preflightSummary).unresolvedCount)).toBe(0);
      expect(
        recs((await owner.get(kb(kbAId, "/proposals?status=open"))).items).some(
          (i) => i.id === pAId,
        ),
      ).toBe(true);

      const rej = asRecord(
        (
          await owner.post(kb(kbAId, `/proposals/${pAId}/reject`), {
            note: "Fix broken link before merging.",
          })
        ).proposal,
      );
      expect(rej.status).toBe("rejected");
      expect(rej.reviewNote).toBe("Fix broken link before merging.");

      const pB = await prop(
        full,
        kbAId,
        authPage,
        authMd({
          status: "stable",
          extraNote: "Approved revision note: clock skew is 60s.",
        }),
        "Document 60s clock skew policy",
      );
      const pBId = String(asRecord(pB.proposal).id);
      const pStale = await prop(
        full,
        kbAId,
        authPage,
        authMd({
          status: "stable",
          extraNote: "Forced revision note: supersedes prior revision.",
        }),
        "Concurrent proposal built against older version",
      );
      const pStaleId = String(asRecord(pStale.proposal).id);

      const appB = await owner.post(kb(kbAId, `/proposals/${pBId}/approve`), {
        note: "Looks accurate.",
      });
      expect(asRecord(appB.proposal).status).toBe("approved");
      expect(
        String(asRecord(appB.proposal).appliedCommitSha ?? "").length,
      ).toBeGreaterThan(6);
      expect(String(asRecord(appB.page).markdown)).toContain(
        "Approved revision note: clock skew is 60s.",
      );
      expect(await pageMd(owner, kbAId, authPage)).toContain(
        "Approved revision note: clock skew is 60s.",
      );

      const conf = await owner.post(
        kb(kbAId, `/proposals/${pStaleId}/approve`),
        {},
        409,
      );
      expect(asRecord(conf.error).code).toBe("version_conflict");

      const force = await owner.post(
        kb(kbAId, `/proposals/${pStaleId}/approve`),
        { force: true, note: "Force merge after manual review." },
      );
      expect(asRecord(force.proposal).status).toBe("approved");
      expect(
        String(asRecord(force.proposal).appliedCommitSha ?? "").length,
      ).toBeGreaterThan(6);
      expect(String(asRecord(force.page).markdown)).toContain(
        "Forced revision note: supersedes prior revision.",
      );
    });

    test("POST /api/v1/kbs/:kbId/claims/check-diff detects line_overlap, file_deleted, and clean unrelated diffs", async () => {
      const check = (gitDiff: string, includePrompt?: boolean) =>
        kbAOnly.post(kb(kbAId, "/claims/check-diff"), {
          gitDiff,
          ...(includePrompt ? { includePrompt } : {}),
        });
      const hasDriftClaim = (r: Rec, id: string, reason: string) =>
        has(
          recs(r.affectedPages).find((p) => p.path === authPage)
            ?.affectedClaims,
          (c) => c.claimId === id && c.reason === reason,
        );

      const ov = await check(
        "diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -15,6 +15,6 @@\n-  const skewSec = 30;\n+  const skewSec = 60;",
        true,
      );
      expect(ov.hasDrift).toBe(true);
      expect(Number(ov.totalAffectedPages)).toBeGreaterThanOrEqual(1);
      expect(Number(ov.totalAffectedClaims)).toBeGreaterThanOrEqual(1);
      expect(String(ov.repairPrompt ?? "").length).toBeGreaterThan(50);
      expect(hasDriftClaim(ov, authClaimId, "line_overlap")).toBe(true);

      const del = await check(
        "diff --git a/src/legacy-session.ts b/src/legacy-session.ts\ndeleted file mode 100644\n--- a/src/legacy-session.ts\n+++ /dev/null\n@@ -1,5 +0,0 @@\n-export function readLegacySession() {\n-  return null;\n-}",
      );
      expect(del.hasDrift).toBe(true);
      expect(hasDriftClaim(del, legacyClaimId, "file_deleted")).toBe(true);

      const clean = await check(
        "diff --git a/src/unrelated-widget.ts b/src/unrelated-widget.ts\n--- a/src/unrelated-widget.ts\n+++ b/src/unrelated-widget.ts\n@@ -1,2 +1,2 @@\n-export const label = 'old';\n+export const label = 'new';",
        true,
      );
      expect(clean.hasDrift).toBe(false);
      expect(asArray(clean.affectedPages)).toHaveLength(0);
      expect(clean.repairPrompt).toBeUndefined();
    });

    test("CLI smoke checks: init --dry-run, verify --help, and proposal --help", async () => {
      const cwd = harness.tmpDir("okfkb-cli-init-smoke-");
      const env = cleanEnv({
        OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-cli-config-smoke-"),
        OKFKB_API_URL: baseUrl,
        OKFKB_API_KEY: kbAOnlyKey,
      });
      const dj = await cliJson(
        ["init", "--kb", kbAId, "--dry-run", "--json"],
        cwd,
        env,
      );
      expect([dj.dryRun, dj.kbId]).toEqual([true, kbAId]);

      const vh = (await cliOk(["verify", "--help"], cwd, env)).stdout;
      expect(vh).toContain("okfkb verify --diff");
      expect(vh).toContain("--fail-on-drift");

      const ph = (await cliOk(["proposal", "--help"], cwd, env)).stdout;
      expect(ph).toContain("okfkb proposal <subcommand>");
      expect(ph).toContain("approve");
    });

    test("Mermaid linter detects invalid_mermaid in broken proposals and passes valid flowchart TD", async () => {
      const mermaidErrs = (r: Rec) =>
        recs(asRecord(r.proposal).lintWarnings).filter(
          (w) => w.code === "invalid_mermaid",
        );
      const bMd = mdDoc(
        "架构设计",
        "Broken Mermaid Proposal",
        "Page with malformed mermaid diagrams.",
        "## Diagram\n\n```mermaid\nsubgraph AuthCluster\n  A --> B\n```\n\n```mermaid\nnotADiagramHeader\n  X --> Y\n```",
        "draft",
      );
      expect(
        mermaidErrs(
          await prop(
            full,
            kbAId,
            "architecture/mermaid-broken.md",
            bMd,
            "Propose page with broken mermaid blocks",
          ),
        ).length,
      ).toBeGreaterThanOrEqual(2);
      const vMd = mdDoc(
        "架构设计",
        "Valid Mermaid Proposal",
        "Page with a valid flowchart TD diagram.",
        '## Diagram\n\n```mermaid\nflowchart TD\n  subgraph AuthFlow["Auth Flow"]\n    Client[Client] --> Gateway[API Gateway]\n    Gateway --> Validator[Token Validator]\n  end\n```',
        "draft",
      );
      expect(
        mermaidErrs(
          await prop(
            full,
            kbAId,
            "architecture/mermaid-valid.md",
            vMd,
            "Propose page with valid flowchart TD",
          ),
        ),
      ).toHaveLength(0);
    });

    test("MCP toolset profiles (?profile=agent, ?profile=read, ?profile=full, and X-OKF-MCP-Profile header)", async () => {
      const agentTools =
        "kb_attest_computation kb_benchmark_runs kb_business_graph kb_check_diff kb_check_duplicate kb_compile_scenario kb_context kb_eval_suites kb_impact_analysis kb_ledger_get kb_ledger_open kb_ledger_record kb_list_computations kb_list_requests kb_list_scenarios kb_propose_page kb_read_batch kb_read_evidence kb_request_knowledge kb_scenario_audit kb_search kb_sync_provision_status".split(
          " ",
        );
      const readTools =
        "kb_attest_computation kb_benchmark_runs kb_business_graph kb_context kb_eval_suites kb_impact_analysis kb_ledger_get kb_list_computations kb_list_scenarios kb_read kb_read_batch kb_read_evidence kb_search kb_sync_provision_status".split(
          " ",
        );
      for (const [qs, tools] of [
        ["?profile=agent", agentTools],
        ["?profile=read", readTools],
      ] as Array<[string, string[]]>) {
        expect(
          await kbAOnly.mcpNames("tools/list", "tools", "name", qs),
        ).toEqual(tools);
        expect(
          await kbAOnly.mcpNames(
            "resources/templates/list",
            "resourceTemplates",
            "uriTemplate",
            qs,
          ),
        ).toEqual(ALL_TPLS);
        expect(
          await kbAOnly.mcpNames("prompts/list", "prompts", "name", qs),
        ).toEqual(ALL_PROMPTS);
      }
      const fNames = await kbAOnly.mcpNames(
        "tools/list",
        "tools",
        "name",
        "?profile=full",
      );
      expect(fNames).toEqual(ALL_TOOLS);
      expect(fNames).toHaveLength(61);
      expect(agentTools).toHaveLength(22);
      expect(readTools).toHaveLength(14);
      const wave4FullOnlyTools = [
        "kb_compile",
        "kb_create",
        "kb_list_connector_plugins",
        "kb_sync_browse",
        "kb_sync_delete",
        "kb_sync_list",
        "kb_sync_logs",
        "kb_sync_run",
        "kb_sync_test",
        "kb_sync_upsert",
      ];
      for (const tool of wave4FullOnlyTools) {
        expect(fNames).toContain(tool);
        expect(agentTools).not.toContain(tool);
        expect(readTools).not.toContain(tool);
      }
      expect(fNames).toContain("kb_list_faqs");
      expect(fNames).toContain("kb_verify_page");
      expect(fNames).toContain("kb_migrate_v03");
      expect(fNames).toContain("kb_share_pattern");
      expect(fNames).toContain("kb_pull_patterns");
      expect(
        await kbAOnly.mcpNames("tools/list", "tools", "name", "", {
          "X-OKF-MCP-Profile": "agent",
        }),
      ).toEqual(agentTools);
    });

    test(
      "Pure zero-vector OKF v0.3 capabilities, untrusted source_chunk fallback, Q&A, and /reindex RBAC",
      { timeout: 30_000 },
      async () => {
        const caps = asRecord((await anon.get("/health/ready")).capabilities);
        expect(caps).toEqual({
          okfVersion: "0.3",
          epistemicGraph: true,
          bm25: true,
        });
        const compat = await kbAOnly.search(kbAId, "HMAC-SHA256", {
          mode: "hybrid",
        });
        expect(compat.expandHops).toBe(1);
        expect(asArray(compat.results).length).toBeGreaterThanOrEqual(1);

        const cl = await harness.boot("okfkb-v03-closure-e2e-", {
          API_KEY_SECRET: PROD_SECRET,
        });
        const cOwner = (
          await cl.setupOwner(
            "closure@coding-agent.test",
            "Closure Owner",
            "ClosurePassword123!",
            "Closure Workspace",
            "10.0.0.19",
          )
        ).client;
        const cKbId = await mkKb(cOwner, "OKF v0.3 Retrieval Closure KB");

        const rawSrcId = await cOwner.uploadSource(
          cKbId,
          "oauth-session-notes.md",
          "# OAuth Session Notes\n\nOAuth token session expiration requires refresh cookie validation and strict login authorization checks.\n",
        );

        const rawIncluded = await cOwner.search(
          cKbId,
          "OAuth token expiration",
          {
            mode: "graph",
            includeRaw: true,
          },
        );
        const rawHit = recs(rawIncluded.results).find(
          (h) => h.kind === "source_chunk" && h.sourceId === rawSrcId,
        );
        expect(rawHit).toBeDefined();
        expect(rawHit?.untrusted).toBe(true);
        expect(String(rawHit?.content)).toMatch(
          /^<untrusted-snippet source="[^"]+">[\s\S]*<\/untrusted-snippet>$/u,
        );

        const rawExcluded = await cOwner.search(
          cKbId,
          "OAuth token expiration",
          {
            mode: "graph",
            includeRaw: false,
          },
        );
        expect(
          recs(rawExcluded.results).some((h) => h.kind === "source_chunk"),
        ).toBe(false);

        await seed(
          cOwner,
          cKbId,
          "architecture/oauth-session.md",
          mdDoc(
            "架构设计",
            "OAuth Authentication & Session Policy",
            "OAuth login, token issuance, and session expiration rules.",
            "## Token Expiration\n\nOAuth authorization validates every login token and enforces sliding session expiration windows.",
          ),
        );

        const ranked = await cOwner.search(cKbId, "OAuth token expiration", {
          mode: "graph",
          includeRaw: true,
        });
        const rHits = recs(ranked.results);
        const okfIdx = rHits.findIndex(
          (h) =>
            h.kind === "section" && h.page === "architecture/oauth-session.md",
        );
        const rawIdx = rHits.findIndex(
          (h) => h.kind === "source_chunk" && h.sourceId === rawSrcId,
        );
        expect(okfIdx).toBe(0);
        expect(rawIdx).toBeGreaterThan(okfIdx);
        expect(Number(rHits[okfIdx]?.score)).toBeGreaterThan(
          Number(rHits[rawIdx]?.score),
        );

        await cOwner.del(kb(cKbId, `/sources/${rawSrcId}`));
        const afterDel = await cOwner.search(cKbId, "OAuth token expiration", {
          mode: "graph",
          includeRaw: true,
        });
        expect(
          recs(afterDel.results).some(
            (h) => h.kind === "source_chunk" && h.sourceId === rawSrcId,
          ),
        ).toBe(false);

        await seed(
          cOwner,
          cKbId,
          "architecture/redis-cache.md",
          redisCacheMd(),
        );
        const ask = await cOwner.post("/api/v1/ask", {
          kbId: cKbId,
          question: "How does Redis cache eviction policy work?",
          stream: false,
        });
        expect(ask.mode).toBe("extractive-fallback");
        expect(
          recs(ask.citations).some(
            (c) => c.page === "architecture/redis-cache.md",
          ),
        ).toBe(true);

        const vKey = (
          await cOwner.createKey({
            name: "Viewer Reindex Test Key",
            role: "viewer",
            scopes: ["kb:read"],
          })
        ).secretKey;
        const eKey = (
          await cOwner.createKey({
            name: "Editor Reindex Test Key",
            role: "editor",
            scopes: ["kb:read", "kb:write"],
          })
        ).secretKey;

        await cl.client.go("POST", kb(cKbId, "/reindex"), 403, undefined, {
          token: vKey,
        });
        const re = await cl.client.post(kb(cKbId, "/reindex"), undefined, 200, {
          token: eKey,
        });
        expect(re).toEqual({
          kbId: cKbId,
          pageCount: 2,
          sectionCount: Number(re.sectionCount),
        });
        expect(Number(re.sectionCount)).toBeGreaterThanOrEqual(2);
      },
    );

    test(
      "Resumable compilation (resumeJobId) and large-repo Git ingestion (>100 files)",
      { timeout: 30_000 },
      async () => {
        const wk = await harness.boot("okfkb-worker-e2e-", {
          API_KEY_SECRET: PROD_SECRET,
          SERVER_ROLE: "all",
          WORKER_POLL_MS: "100",
        });
        const wOwner = (
          await wk.setupOwner(
            "compiler@coding-agent.test",
            "Compiler Owner",
            "CompilerPassword123!",
            "Compiler Workspace",
            "10.0.0.12",
          )
        ).client;
        const wKbId = await mkKb(wOwner, "Large Repo & Resume KB");

        const files: Record<string, string> = {
          "README.md":
            "# Large Synthetic Repo\n\nContains 120 files for explorer E2E testing.\n",
          "package.json": JSON.stringify(
            { name: "large-synthetic-repo", version: "1.0.0" },
            null,
            2,
          ),
        };
        for (let i = 1; i <= 118; i += 1) {
          const p = String(i).padStart(3, "0");
          files[`src/module-${p}.ts`] =
            `export const moduleId${p} = "mod-${p}";\nexport function compute${p}(n: number): number { return n + ${i}; }\n`;
        }
        const repoDir = harness.initGitRepo(
          "okfkb-large-repo-",
          files,
          "Seed 120 files",
        );

        const largeSrc = asRecord(
          (
            await wOwner.post(
              kb(wKbId, "/sources"),
              { type: "git", name: "large-synthetic-repo", uri: repoDir },
              201,
            )
          ).source,
        );
        const meta = asRecord(largeSrc.metadata);
        expect(Number(meta.fileCount)).toBe(120);
        expect(asArray(meta.files)).toHaveLength(120);
        expect(meta.repoRoot).toBe(realpathSync(repoDir));
        expect(Number(meta.indexedOnlyFileCount)).toBeGreaterThan(0);
        expect(
          recs(
            (
              await wOwner.get(
                kb(
                  wKbId,
                  `/sources/${String(largeSrc.id)}/chunks?pageSize=100`,
                ),
              )
            ).chunks,
          )
            .map((e) => String(e.content ?? ""))
            .join("\n"),
        ).toContain("## Repository File Index");

        const srcAId = await wOwner.uploadSource(
          wKbId,
          "done-source.md",
          "# Done Source\n\nAlready compiled content.\n",
        );
        const srcBId = await wOwner.uploadSource(
          wKbId,
          "remaining-source.md",
          "# Remaining Source\n\n## Rate Limiter\n\nSliding window token bucket enforces per-tenant burst quotas.\n",
        );

        const sentinelP = "topics/checkpoint-done.md",
          remainingP = "topics/resumed-next.md";
        await seed(
          wOwner,
          wKbId,
          sentinelP,
          mdDoc(
            "业务概念",
            "Checkpoint Done Page",
            "Already compiled prior to interruption.",
            "## Sentinel\n\nCHECKPOINT_SENTINEL_UNTOUCHED",
            "draft",
          ),
        );

        const priorId = "job_prior_checkpoint_e2e",
          nowIso = new Date().toISOString();
        await wk.runtime.db.upsertCompileJob({
          id: priorId,
          kbId: wKbId,
          workspaceId: "ws-default",
          type: "compile",
          status: "failed",
          progress: 50,
          currentStep: "generating",
          message: "Interrupted mid-compile",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        await wk.runtime.db.saveCompileJobOptions(priorId, {
          mode: "full",
          checkpoint: {
            plan: {
              summary: "Checkpointed two-page compile plan",
              pages: [
                {
                  path: sentinelP,
                  title: "Checkpoint Done Page",
                  type: "concept",
                  purpose: "Already completed before interruption",
                  seedSourceIds: [srcAId],
                },
                {
                  path: remainingP,
                  title: "Resumed Next Page",
                  type: "concept",
                  purpose: "Compile remaining source on resume",
                  seedSourceIds: [srcBId],
                },
              ],
            },
            completedPages: [sentinelP],
          },
        });

        await wOwner.go("POST", kb(wKbId, "/compile"), 404, {
          mode: "full",
          resumeJobId: "job_does_not_exist",
        });
        const resJob = await wOwner.post(
          kb(wKbId, "/compile"),
          { mode: "full", resumeJobId: priorId },
          202,
        );
        const resJobId = String(asRecord(resJob.job).id);

        let status = "";
        for (let i = 0; i < 80; i += 1) {
          status = String(
            asRecord((await wOwner.get(`/api/v1/jobs/${resJobId}`)).job).status,
          );
          if (status === "complete" || status === "failed") break;
          await Bun.sleep(100);
        }
        expect(status).toBe("complete");
        expect(await pageMd(wOwner, wKbId, sentinelP)).toContain(
          "CHECKPOINT_SENTINEL_UNTOUCHED",
        );
        expect(await pageMd(wOwner, wKbId, remainingP)).toContain(
          "Sliding window token bucket",
        );
      },
    );

    test("Signed sync webhooks (GitHub HMAC-SHA256 & GitLab secret token)", async () => {
      const hook = (
        url: string,
        headers: Record<string, string>,
        body: string,
      ) =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body,
        });
      const mkConn = async (
        name: string,
        type: string,
        config: Rec,
        secret: string,
      ) => {
        const r = await owner.go("POST", kb(kbAId, "/sync-connections"), 201, {
          name,
          type,
          config,
        });
        expect(r.text).not.toContain(secret);
        const conn = asRecord(r.json?.connection);
        expect(asRecord(conn.configSummary).hasWebhookSecret).toBe(true);
        return `${baseUrl}/api/v1/webhooks/sync/${String(conn.id)}`;
      };

      const ghSec = "gh-webhook-super-secret-e2e-98765";
      const ghUrl = await mkConn(
        "GitHub Webhook Test Repo",
        "github",
        {
          owner: "acme",
          repo: "okf-docs",
          branch: "main",
          webhookSecret: ghSec,
        },
        ghSec,
      );
      const ping = JSON.stringify({ zen: "Design for failure.", hook_id: 42 });
      expect(
        (await hook(ghUrl, { "X-GitHub-Event": "ping" }, ping)).status,
      ).toBe(401);
      expect(
        (
          await hook(
            ghUrl,
            {
              "X-GitHub-Event": "ping",
              "X-Hub-Signature-256": `sha256=${"0".repeat(64)}`,
            },
            ping,
          )
        ).status,
      ).toBe(401);
      const sig = `sha256=${createHmac("sha256", ghSec).update(ping).digest("hex")}`;
      const okPing = await hook(
        ghUrl,
        { "X-GitHub-Event": "ping", "X-Hub-Signature-256": sig },
        ping,
      );
      expect(okPing.status).toBe(200);
      expect(await okPing.json()).toEqual({ ok: true, event: "ping" });

      const glSec = "gl-webhook-super-secret-e2e-54321";
      const glUrl = await mkConn(
        "GitLab Webhook Test Project",
        "gitlab",
        { projectId: "acme/okf-docs", branch: "main", webhookSecret: glSec },
        glSec,
      );
      const glBad = await hook(
        glUrl,
        {
          "X-Gitlab-Token": "wrong-gitlab-token",
          "X-Gitlab-Event": "Push Hook",
        },
        JSON.stringify({ object_kind: "push" }),
      );
      expect(glBad.status).toBe(401);
      const glIgn = await hook(
        glUrl,
        { "X-Gitlab-Token": glSec, "X-Gitlab-Event": "Issue Hook" },
        JSON.stringify({ object_kind: "issue" }),
      );
      expect(glIgn.status).toBe(200);
      expect(await glIgn.json()).toEqual({
        ok: true,
        ignored: true,
        event: "issue hook",
      });
    });

    test("CLI offline --local search & context plus init --ci github --profile agent", async () => {
      const bDir = harness.tmpDir("okfkb-local-bundle-");
      mkdirSync(path.join(bDir, "architecture"), { recursive: true });
      mkdirSync(path.join(bDir, "runbooks"), { recursive: true });
      writeFileSync(
        path.join(bDir, "architecture", "auth-flow.md"),
        authMd({ status: "stable" }),
      );
      writeFileSync(
        path.join(bDir, "runbooks", "key-rollover.md"),
        rolloverMd(),
      );

      const offEnv = cleanEnv(
        { OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-offline-config-") },
        "OKFKB_",
      );
      const ls = await cliJson(
        ["search", "HMAC-SHA256", "--local", bDir, "--json"],
        bDir,
        offEnv,
      );
      expect(has(ls.results, (h) => h.page === authPage)).toBe(true);

      const gs = await cliJson(
        [
          "search",
          "--local",
          bDir,
          "--mode",
          "graph",
          "--expand-hops",
          "1",
          "HMAC-SHA256",
          "--json",
        ],
        bDir,
        offEnv,
      );
      expect(gs.expandHops).toBe(1);
      expect(has(gs.results, (h) => h.page === authPage)).toBe(true);

      const kbHelp = (await cliOk(["kb", "--help"], bDir, offEnv)).stdout;
      for (const sub of [
        "reindex",
        "verify",
        "migrate-v03",
        "share-pattern",
        "pull-patterns",
      ])
        expect(kbHelp).toContain(sub);
      expect(
        (await cliOk(["search", "--help"], bDir, offEnv)).stdout,
      ).toContain("graph|bm25|exact");

      const cj = await cliJson(
        [
          "context",
          "HMAC-SHA256",
          "--files",
          "src/auth.ts",
          "--local",
          bDir,
          "--format",
          "json",
        ],
        bDir,
        offEnv,
      );
      const cm = recs(cj.matchedPages);
      expect(String(cj.packedMarkdown)).toContain("Authentication Flow");
      expect([cm[0]?.page, cm[0]?.reason]).toEqual([authPage, "file_match"]);
      expect(has(cj.neighborPages, (e) => e.page === runbookPage)).toBe(true);

      const ciDir = harness.tmpDir("okfkb-cli-ci-smoke-");
      const ciEnv = {
        ...offEnv,
        OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-cli-ci-config-"),
        OKFKB_API_URL: baseUrl,
        OKFKB_API_KEY: kbAOnlyKey,
      };
      const ciJ = await cliJson(
        [
          "init",
          "--kb",
          kbAId,
          "--ci",
          "github",
          "--profile",
          "agent",
          "--dry-run",
          "--json",
        ],
        ciDir,
        ciEnv,
      );
      expect([ciJ.dryRun, ciJ.mcpProfile]).toEqual([true, "agent"]);
      const wfEnd = path.join(".github", "workflows", "okf-kb-drift.yml");
      expect(
        has(
          ciJ.ci,
          (e) => e.provider === "github" && String(e.path).endsWith(wfEnd),
        ),
      ).toBe(true);
      const mcps = recs(ciJ.mcp);
      expect(mcps.length).toBeGreaterThan(0);
      for (const e of mcps) {
        expect(e.profile).toBe("agent");
        expect(String(e.endpointUrl)).toContain("profile=agent");
      }
    });

    test("Wave E/F: lifecycle demotion (0.4x) and typed epistemic graph context pack", async () => {
      const eKbId = await mkKb(owner, "Epistemic Lifecycle KB");
      await seed(
        owner,
        eKbId,
        "architecture/auth-v2.md",
        mdDoc(
          "架构设计",
          "Auth V2 Rotation Contract",
          "Active epistemicTokenRotation architecture using Ed25519 keys.",
          "## Token Rotation\n\nThe epistemicTokenRotation service rotates Ed25519 signing keys every 24 hours.",
        ),
      );
      await seed(
        owner,
        eKbId,
        "architecture/auth-v1.md",
        mdDoc(
          "架构设计",
          "Auth V1 Legacy Rotation",
          "Deprecated epistemicTokenRotation design superseded by Auth V2.",
          "## Legacy Token Rotation\n\nThe epistemicTokenRotation v1 service used static HMAC keys for epistemicTokenRotation checks.",
          "deprecated",
          { superseded_by: "architecture/auth-v2.md" },
        ),
      );
      await seed(
        owner,
        eKbId,
        "architecture/auth-conflict.md",
        mdDoc(
          "架构设计",
          "Auth Contradicting Notes",
          "Conflicting notes about signing key expiry windows.",
          "## Conflicting Expiry\n\nClaims signing keys never expire in production clusters, opposing the active policy.",
          "draft",
          { contradicts: ["architecture/auth-v2.md"] },
        ),
      );

      const hits = recs(
        (await full.search(eKbId, "epistemicTokenRotation", { mode: "bm25" }))
          .results,
      );
      const v2 = hits.findIndex((h) => h.page === "architecture/auth-v2.md"),
        v1 = hits.findIndex((h) => h.page === "architecture/auth-v1.md");
      expect(v2).toBeGreaterThanOrEqual(0);
      expect(v1).toBeGreaterThan(v2);
      expect(Number(hits[v2]?.score)).toBeGreaterThan(Number(hits[v1]?.score));
      expect(hits[v1]?.status).toBe("deprecated");
      expect(String(hits[v1]?.supersededBy ?? "")).toContain(
        "architecture/auth-v2",
      );

      const pack = await full.post("/api/v1/context/pack", {
        kbId: eKbId,
        query: "epistemicTokenRotation",
        includeGraphNeighbors: true,
        includeProvenance: true,
        maxTokens: 6000,
      });
      const matched = recs(pack.matchedPages);
      const neighbors = recs(pack.neighborPages);
      const warns = asArray(pack.warnings).map(String);
      const v1M = matched.find((e) => e.page === "architecture/auth-v1.md");
      const v2M = matched.find((e) => e.page === "architecture/auth-v2.md");
      const conf =
        matched.find((e) => e.page === "architecture/auth-conflict.md") ??
        neighbors.find((e) => e.page === "architecture/auth-conflict.md");
      expect([v1M?.epistemicAlert, v1M?.relation, v2M?.epistemicAlert]).toEqual(
        ["supersedes", "supersedes", "supersedes"],
      );
      expect([conf?.relation, conf?.epistemicAlert]).toEqual([
        "contradicts",
        "contradicts",
      ]);
      expect(
        warns.some(
          (w) =>
            w.includes("[deprecated]") &&
            w.includes("architecture/auth-v1.md") &&
            w.includes("architecture/auth-v2.md"),
        ),
      ).toBe(true);
      expect(
        warns.some(
          (w) =>
            w.includes("[contradicts]") &&
            w.includes("architecture/auth-conflict.md"),
        ),
      ).toBe(true);
    });

    test("Wave E/F: pre-write duplicate guard over REST and MCP kb_check_duplicate", async () => {
      const chk = async (p: Rec, dup: boolean) => {
        const r = await kbAOnly.post(kb(kbAId, "/pages/check-duplicate"), p);
        const m = await kbAOnly.mcpTool("kb_check_duplicate", {
          kbId: kbAId,
          ...p,
        });
        expect([r.hasDuplicates, m.hasDuplicates]).toEqual([dup, dup]);
        for (const res of [r, m]) {
          if (dup)
            expect(has(res.candidates, (c) => c.path === authPage)).toBe(true);
          else expect(asArray(res.candidates)).toHaveLength(0);
        }
      };
      await chk(
        { title: "Authentication Flow", markdown: authMd({ status: "draft" }) },
        true,
      );
      await chk(
        {
          title: "Quantum Telemetry Cooling",
          markdown: mdDoc(
            "业务概念",
            "Quantum Telemetry Cooling",
            "Cryogenic helium loop calibration for optical sensors.",
            "## Cryostat Calibration\n\nHelium pressure sensors stabilize superconducting coils at 4.2 Kelvin.",
            "draft",
          ),
        },
        false,
      );
    });

    test("Wave E/F: strict OKF linter (/lint) and DLP proposal gate (blockOnDlp true vs false)", async () => {
      const lKbId = await mkKb(owner, "Strict Lint & DLP KB", "docs");
      const leaked = "ghp_0123456789abcdefghij0123456789abcd";
      await seed(
        owner,
        lKbId,
        "architecture/lint-target.md",
        `---\ntype: 架构设计\ntitle: Strict Lint Target\ndescription: Page exercising DLP, stale verification, table escaped pipe, and wanted pages.\nstatus: draft\ngenerated:\n  by: okf-kb/compiler\n  at: "2026-06-15T12:00:00Z"\nverified:\n  - by: reviewer@okf.test\n    at: "2026-06-01T08:00:00Z"\n---\n\n# Strict Lint Target\n\n## Hygiene Violations\n\nLocal file path: /Users/alice/secret/config.env\nToken sample: ${leaked}\nSee missing spec: [Wanted Spec](../specs/wanted-target.md)\n\n| Column | Reference |\n| --- | --- |\n| Auth | [[Auth Spec\\|Alias]] |\n`,
      );

      const lint = await full.get(kb(lKbId, "/lint"));
      const codes = new Set(recs(lint.warnings).map((w) => String(w.code)));
      for (const c of ["dlp_leak", "stale_verification", "table_escaped_pipe"])
        expect(codes.has(c)).toBe(true);
      expect(
        recs(lint.wantedPages).some(
          (e) => e.target === "specs/wanted-target.md",
        ),
      ).toBe(true);

      const dlpMd = mdDoc(
        "运维手册",
        "Secret Leak Draft",
        "Proposal containing local path and token.",
        `## Credentials\n\nInspect /Users/alice/secret and token ${leaked}.`,
        "draft",
      );
      const blk = await prop(
        full,
        lKbId,
        "runbooks/secret-draft.md",
        dlpMd,
        "Should be blocked by DLP guard",
        { blockOnDlp: true },
        422,
      );
      expect(String(asRecord(blk.error).message)).toContain("dlp_violation");
      expect(asRecord(asRecord(blk.error).details).reason).toBe(
        "dlp_violation",
      );

      const ok = await prop(
        full,
        lKbId,
        "runbooks/secret-draft.md",
        dlpMd,
        "Allowed when blockOnDlp is false",
        { blockOnDlp: false },
      );
      expect(
        recs(asRecord(ok.proposal).lintWarnings).some(
          (w) => w.code === "dlp_leak",
        ),
      ).toBe(true);
    });

    test("Wave E/F: tri-state fact sweep (REST & MCP dry-run + applyAsProposals)", async () => {
      const sKbId = await mkKb(owner, "Tri-State Fact Sweep KB", "docs");
      const stale = "Session timeout is 15 minutes",
        nextFact = "Session timeout is 45 minutes";
      const authP = "architecture/session-policy.md",
        restateP = "runbooks/session-ops.md",
        histP = "archive/2025-old.md";

      await seed(
        owner,
        sKbId,
        authP,
        mdDoc(
          "架构设计",
          "Session Policy",
          "Authoritative session lifetime specification.",
          `## Timeout Rule\n\n${stale} across all authenticated API sessions.`,
        ),
      );
      await seed(
        owner,
        sKbId,
        restateP,
        mdDoc(
          "运维手册",
          "Session Operations Runbook",
          "Living operations guide referencing session timeouts.",
          `## Triage Checks\n\nRemember that ${stale} when diagnosing unexpected logouts.`,
          "draft",
        ),
      );
      await seed(
        owner,
        sKbId,
        histP,
        mdDoc(
          "历史归档",
          "2025 Legacy Session Incident",
          "Historical incident record that must never be edited.",
          `## Postmortem\n\nAt the time of the incident, ${stale}.`,
          "deprecated",
        ),
      );

      const base = { targetPath: authP, staleClaim: stale, newFact: nextFact };
      const dry = await full.post(kb(sKbId, "/facts/sweep"), {
        ...base,
        applyAsProposals: false,
      });
      expect([dry.applied, asRecord(dry.authoritative).path]).toEqual([
        false,
        authP,
      ]);
      expect(recs(dry.restatements).map((i) => i.path)).toEqual([restateP]);
      expect(recs(dry.historicalPreserved).map((i) => i.path)).toEqual([histP]);
      expect(asArray(dry.createdProposals)).toHaveLength(0);

      const mDry = await full.mcpTool("kb_fact_sweep", {
        kbId: sKbId,
        ...base,
        applyAsProposals: false,
      });
      expect([mDry.applied, asRecord(mDry.authoritative).path]).toEqual([
        false,
        authP,
      ]);
      expect([
        asArray(mDry.restatements).length,
        asArray(mDry.historicalPreserved).length,
        asArray(mDry.createdProposals).length,
      ]).toEqual([1, 1, 0]);
      expect(
        asArray((await full.get(kb(sKbId, "/proposals"))).items),
      ).toHaveLength(0);

      const app = await full.post(
        kb(sKbId, "/facts/sweep"),
        { ...base, applyAsProposals: true },
        201,
      );
      expect(app.applied).toBe(true);
      const props = recs(app.createdProposals);
      expect(props).toHaveLength(2);
      const aProp = props.find((p) => p.classification === "authoritative"),
        rProp = props.find((p) => p.classification === "restatement");
      expect(aProp?.path).toBe(authP);
      expect(String(aProp?.diffText)).toContain(nextFact);
      expect(rProp?.path).toBe(restateP);
      expect(String(rProp?.diffText)).toContain(
        "../architecture/session-policy.md",
      );
      expect(props.some((p) => p.path === histP)).toBe(false);
      expect(recs(app.historicalPreserved).map((i) => i.path)).toEqual([histP]);
      expect(
        String(asRecord((await full.getPage(sKbId, histP)).page).markdown),
      ).toContain(stale);
    });

    test("Wave E/F + Shift-Left CLI smoke checks: init --hook pre-push --dry-run --json, fact-sweep --help, kb --help", async () => {
      const cwd = harness.tmpDir("okfkb-cli-wave-ef-");
      const env = cleanEnv({
        OKFKB_CONFIG_DIR: harness.tmpDir("okfkb-cli-wave-ef-cfg-"),
        OKFKB_API_URL: baseUrl,
        OKFKB_API_KEY: kbAOnlyKey,
      });
      const hj = await cliJson(
        ["init", "--kb", kbAId, "--hook", "pre-push", "--dry-run", "--json"],
        cwd,
        env,
      );
      expect(hj.dryRun).toBe(true);
      expect(has(hj.hooks, (h) => h.hook === "pre-push")).toBe(true);
      for (const [cmd, needles] of [
        ["fact-sweep", ["okfkb fact-sweep", "--propose"]],
        ["kb", ["lint"]],
        ["faq", ["okfkb faq", "list", "add", "delete"]],
        ["workspace", ["usage"]],
      ] as Array<[string, string[]]>) {
        const out = (await cliOk([cmd, "--help"], cwd, env)).stdout;
        for (const n of needles) expect(out).toContain(n);
      }
    });

    test("Wave G: Prometheus /metrics text exposition and optional token protection", async () => {
      await full.search(kbAId, "authentication", { mode: "bm25" });
      const open = await anon.go("GET", "/metrics", 200);
      expect(open.headers.get("content-type")).toContain(
        "text/plain; version=0.0.4",
      );
      expect(open.text).toContain("okf_http_requests_total");
      expect(open.text).toContain("okf_search_requests_total");

      const tok = "prom-secret-token-wave-g-001";
      const mb = await harness.boot("okfkb-metrics-token-", {
        AUTH_REQUIRED: "false",
        API_KEY_SECRET: PROD_SECRET,
        METRICS_ENABLED: "true",
        METRICS_TOKEN: tok,
      });
      await mb.client.go("GET", "/metrics", 401);
      await mb.client.go("GET", "/metrics", 401, undefined, {
        token: "wrong-token",
      });
      const b = await mb.client.go("GET", "/metrics", 200, undefined, {
        token: tok,
      });
      expect(b.headers.get("content-type")).toContain(
        "text/plain; version=0.0.4",
      );
      expect(b.text).toContain("okf_http_requests_total");
      const h = await mb.client.go("GET", "/metrics", 200, undefined, {
        headers: { "X-Metrics-Token": tok },
      });
      expect(h.text).toContain("okf_http_requests_total");
    });

    test("Wave G: stale running compile job recovery transitions abandoned job to failed", async () => {
      const staleId = "job_stale_recovery_e2e",
        staleConnId = "sync_stale_recovery_e2e",
        staleOpId = "prov_stale_recovery_e2e",
        ts = new Date(Date.now() - 3_600_000).toISOString();
      const reason =
        "Recovered stale running compile job after worker interruption";
      await runtime.db.upsertCompileJob({
        id: staleId,
        kbId: kbAId,
        workspaceId: "ws-default",
        type: "compile",
        status: "running",
        progress: 42,
        currentStep: "generating",
        message: "In progress before simulated worker crash",
        startedAt: ts,
        createdAt: ts,
        updatedAt: ts,
      });
      await runtime.db.upsertExternalSyncConnection({
        id: staleConnId,
        workspaceId: "ws-default",
        kbId: kbAId,
        name: "Stale Recovery Connection",
        type: "github",
        sourceIdentityKey: "github:stale-recovery:e2e",
        status: "active",
        syncMode: "incremental",
        syncSchedule: null,
        autoCompile: true,
        autoGenerateScenarios: true,
        syncDeletions: false,
        pendingResync: false,
        encryptedConfig: "{}",
        lastSyncAt: null,
        lastSyncStatus: null,
        lastSyncCursor: null,
        lastSyncSummary: null,
        errorMessage: null,
        createdAt: ts,
        updatedAt: ts,
      });
      await runtime.db.createProvisioningOperation({
        id: staleOpId,
        workspaceId: "ws-default",
        kbId: kbAId,
        connectionId: staleConnId,
        sourceIdentityKey: "github:stale-recovery:e2e",
        connectorType: "github",
        status: "compiling",
        reusedKb: false,
        reusedConnection: false,
        syncRunId: null,
        compileJobId: staleId,
        evaluatedRevisionSha: null,
        generatedDomainCount: 0,
        generatedScenarioCount: 0,
        proposalCount: 0,
        stages: {
          sync: {
            status: "completed",
            startedAt: ts,
            finishedAt: ts,
            detail: null,
            error: null,
          },
          compile: {
            status: "running",
            startedAt: ts,
            finishedAt: null,
            detail: null,
            error: null,
          },
          scenarios: {
            status: "pending",
            startedAt: null,
            finishedAt: null,
            detail: null,
            error: null,
          },
        },
        errorMessage: null,
        traceId: null,
        createdAt: ts,
        updatedAt: ts,
        finishedAt: null,
      });
      expect(
        (await runtime.db.findActiveProvisioningOperation(staleConnId))?.id,
      ).toBe(staleOpId);
      expect(
        await runtime.db.recoverStaleRunningJobs(
          new Date(Date.now() - 60_000).toISOString(),
          reason,
        ),
      ).toBe(1);
      const job = await runtime.db.getCompileJob(staleId);
      expect(job?.status).toBe("failed");
      expect(job?.error).toBe(reason);
      expect(typeof job?.finishedAt).toBe("string");
      const recoveredOp = await runtime.db.getProvisioningOperation(
        "ws-default",
        staleOpId,
      );
      expect(recoveredOp?.status).toBe("failed");
      expect(recoveredOp?.errorMessage).toBe(reason);
      expect(typeof recoveredOp?.finishedAt).toBe("string");
      expect(recoveredOp?.stages.compile.status).toBe("failed");
      expect(recoveredOp?.stages.compile.error).toBe(reason);
      expect(recoveredOp?.stages.scenarios.status).toBe("skipped");
      expect(
        await runtime.db.findActiveProvisioningOperation(staleConnId),
      ).toBeNull();
      await runtime.db.deleteExternalSyncConnection(kbAId, staleConnId);
    });

    test("Wave G: usage metering, workspace monthly token quota (429), and KB max pages limit (422)", async () => {
      await askFb(full, kbAId, "How does token validation work?");
      const usage = await full.get(`${WS}/usage?days=30`);
      expect(usage.workspaceId).toBe("ws-default");
      expect(Number(usage.totalEvents)).toBeGreaterThanOrEqual(1);
      expect(Number(usage.totalTokens)).toBeGreaterThan(0);
      expect(
        Number(recs(usage.byKind).find((e) => e.kind === "qa")?.count),
      ).toBeGreaterThanOrEqual(1);

      const qKey = "okf_wave_g_quota_dev_key";
      const qb = await harness.boot("okfkb-quota-limits-", {
        NODE_ENV: "development",
        AUTH_REQUIRED: "false",
        DEV_API_KEY: qKey,
        API_KEY_SECRET: PROD_SECRET,
        WORKSPACE_MONTHLY_TOKEN_QUOTA: "10",
        KB_MAX_PAGES: "1",
      });
      const qc = createClient(qb.baseUrl, { token: qKey });
      const qKbId = await mkKb(qc, "Quota & Page Limit KB", "docs", "en");

      await seed(
        qc,
        qKbId,
        "architecture/page-one.md",
        authMd({ status: "draft" }),
      );
      await seed(
        qc,
        qKbId,
        "architecture/page-one.md",
        authMd({
          status: "draft",
          extraNote: "Updated existing page remains permitted at kbMaxPages.",
        }),
      );
      const p2 = await qc.put(
        kb(qKbId, "/pages/content"),
        {
          path: "architecture/page-two.md",
          markdown: rolloverMd(),
          message: "Should exceed kbMaxPages",
        },
        422,
      );
      expect(String(asRecord(p2.error).message)).toContain("page limit");

      await askFb(
        qc,
        qKbId,
        "Explain HMAC-SHA256 validation and session lifecycle.",
      );
      const qU = await qc.get(`${WS}/usage`);
      expect(qU.monthlyQuotaTokens).toBe(10);
      expect(qU.quotaExceeded).toBe(true);
      await qc.go("POST", "/api/v1/ask", 429, {
        kbId: qKbId,
        question: "Second question should be throttled by workspace quota.",
        mode: "fallback",
        stream: false,
      });
      await qc.go("POST", kb(qKbId, "/compile"), 429, { mode: "full" });
    });

    test("Wave H: FAQ CRUD, MCP kb_list_faqs, search boost + hitCount, faq/<id> read, and feedback-to-FAQ resolution", async () => {
      const fKbId = await mkKb(owner, "FAQ & Feedback KB", "docs");
      const ssoPath = "architecture/sso-guide.md";
      await seed(
        owner,
        fKbId,
        ssoPath,
        mdDoc(
          "架构设计",
          "Enterprise SSO Guide",
          "OIDC and SAML single sign-on integration details.",
          "## Callback Configuration\n\nConfigure the SSO callback endpoint and timeout parameters in the workspace console.",
        ),
      );

      const cf = await full.post(
        kb(fKbId, "/faqs"),
        {
          question: "如何配置企业 SSO 回调地址？",
          similarQuestions: [
            "SSO callback URL 在哪里设置",
            "OIDC redirect URI 配置位置",
          ],
          answer:
            "在工作区设置的单点登录页面填写 https://kb.example.com/auth/callback 并保存生效。",
          sourcePage: ssoPath,
          tags: ["sso", "oidc"],
        },
        201,
      );
      const faq = asRecord(cf.faq),
        faqId = String(faq.id);
      expect(faqId.startsWith("faq_")).toBe(true);
      expect(asArray(faq.similarQuestions)).toEqual([
        "SSO callback URL 在哪里设置",
        "OIDC redirect URI 配置位置",
      ]);
      expect(
        has((await full.get(kb(fKbId, "/faqs"))).items, (i) => i.id === faqId),
      ).toBe(true);
      expect(
        has(
          (await full.mcpTool("kb_list_faqs", { kbId: fKbId })).items,
          (i) => i.id === faqId,
        ),
      ).toBe(true);

      const faqHits = recs(
        (
          await full.search(fKbId, "SSO callback URL 在哪里设置", {
            mode: "bm25",
          })
        ).results,
      );
      expect(faqHits[0]?.page).toBe(`faq/${faqId}`);
      await Bun.sleep(50);
      const hitRow = recs((await full.get(kb(fKbId, "/faqs"))).items).find(
        (i) => i.id === faqId,
      );
      expect(Number(hitRow?.hitCount)).toBeGreaterThanOrEqual(1);

      const faqRead = await full.post("/api/v1/read", {
        kbId: fKbId,
        page: `faq/${faqId}`,
        sections: ["faq"],
        includeProvenance: true,
      });
      expect(faqRead.page).toBe(`faq/${faqId}`);
      const secs = recs(faqRead.sections);
      expect(secs).toHaveLength(1);
      expect(String(secs[0]?.content)).toContain(
        "https://kb.example.com/auth/callback",
      );
      expect(
        has(
          asRecord(faqRead.provenance).sources,
          (s) => s.resource === ssoPath,
        ),
      ).toBe(true);

      await full.go("POST", "/api/v1/chat", 200, {
        kbId: fKbId,
        mode: "fallback",
        messages: [{ role: "user", content: "SSO 回调超时时间默认是多少秒？" }],
      });
      const sid = String(
        recs((await full.get(`${WS}/chat/sessions?kbId=${fKbId}`)).sessions)[0]!
          .id,
      );
      const asstId = String(
        recs((await full.get(`/api/v1/chat/sessions/${sid}`)).messages).find(
          (m) => m.role === "assistant",
        )?.id,
      );

      const fbR = await full.post(
        `/api/v1/chat/messages/${asstId}/feedback`,
        {
          rating: "down",
          tags: ["incomplete"],
          comment: "Missing default SSO callback timeout value",
          targetKbId: fKbId,
          targetPage: faqHits[0]?.page,
        },
        201,
      );
      expect(asRecord(fbR.feedback).targetPage).toBe(ssoPath);
      const fbId = String(asRecord(fbR.feedback).id);
      const fromFb = await full.post(
        kb(fKbId, "/faqs/from-feedback"),
        {
          feedbackId: fbId,
          answer:
            "SSO 回调默认超时为 30 秒，可通过环境变量 OIDC_CALLBACK_TIMEOUT_SEC 调整。",
          similarQuestions: ["OIDC callback timeout 默认值"],
        },
        201,
      );
      const fbFaq = asRecord(fromFb.faq);
      const resFb = asRecord(fromFb.feedback);
      expect(String(fbFaq.id).startsWith("faq_")).toBe(true);
      expect(fbFaq.sourcePage).toBe(ssoPath);
      expect(resFb.comment).toBe(asRecord(fbR.feedback).comment);
      expect(
        has(
          (await owner.get(`${WS}/audit-logs`)).logs,
          (row) =>
            row.resourceId === fbFaq.id &&
            asRecord(row.metadata).feedbackId === fbId,
        ),
      ).toBe(true);
      expect(String(fbFaq.question)).toContain("SSO 回调超时");
      expect([resFb.id, resFb.governanceStatus]).toEqual([fbId, "resolved"]);
      expect(
        has(
          (await full.get(kb(fKbId, "/feedback?status=resolved"))).feedback,
          (i) => i.id === fbId,
        ),
      ).toBe(true);
    });

    test("Wave H: multi-turn conversational query rewrite resolves ZH/EN pronoun coreference to grounded citations", async () => {
      const rKbId = await mkKb(owner, "Multi-Turn Query Rewrite KB");
      const redisP = "architecture/redis-cache.md",
        tokP = "architecture/session-token.md";
      await seed(
        owner,
        rKbId,
        redisP,
        mdDoc(
          "架构设计",
          "Redis Cache",
          "Distributed Redis cache TTL configuration and eviction behavior.",
          "## 默认超时配置\n\nRedis Cache 的默认超时通过环境变量 `REDIS_CACHE_TTL_SEC` 配置，默认值为 300 秒。",
        ),
      );
      await seed(
        owner,
        rKbId,
        tokP,
        mdDoc(
          "架构设计",
          "Session Token",
          "Session token expiration policy and renewal workflow.",
          "## Token Expiration\n\nWhen a Session Token expires, the gateway rejects requests with HTTP 401 and prompts renewal via refresh token.",
        ),
      );

      const zh = await askFb(full, rKbId, "它的默认超时怎么配？", {
        history: [
          { role: "user", content: "介绍一下 Redis Cache 的架构设计" },
          {
            role: "assistant",
            content: "Redis Cache 负责缓存热点检索结果和会话状态。",
          },
        ],
      });
      expect(recs(zh.citations).some((c) => c.page === redisP)).toBe(true);
      expect(String(zh.answer)).toContain("REDIS_CACHE_TTL_SEC");

      const en = await askFb(full, rKbId, "What happens when it expires?", {
        history: [
          { role: "user", content: "How does Session Token work?" },
          {
            role: "assistant",
            content:
              "Session Token authenticates API requests with a bounded lifetime.",
          },
        ],
      });
      expect(recs(en.citations).some((c) => c.page === tokP)).toBe(true);
      expect(String(en.answer)).toContain("HTTP 401");
    });

    test("POST /api/v1/kbs/:kbId/import/okf imports exported bundle in merge/replace modes, rejects traversal and viewer role", async () => {
      const files = recs((await full.get(kb(kbAId, "/export/okf"))).files).map(
        (f) => ({ path: String(f.path), content: String(f.content) }),
      );
      expect(files.length).toBeGreaterThanOrEqual(3);

      const iKbId = await mkKb(owner, "Imported Target KB");
      const extraP = "concepts/temporary-extra.md";
      await seed(
        owner,
        iKbId,
        extraP,
        mdDoc(
          "业务概念",
          "Temporary Extra Page",
          "Page present before import to test merge vs replace.",
          "Unique temporary extra marker zzz-temp-extra-987.",
          "draft",
        ),
      );

      const merge = await full.post(kb(iKbId, "/import/okf"), {
        mode: "merge",
        files,
        commitMessage: "Merge exported bundle",
      });
      expect([
        merge.kbId,
        merge.mode,
        Number(merge.importedFiles),
        Number(merge.removedFiles),
      ]).toEqual([iKbId, "merge", files.length, 0]);
      expect(Number(merge.pageCount)).toBeGreaterThanOrEqual(4);

      const paths = async () =>
        recs((await full.get(kb(iKbId, "/pages"))).pages).map((p) =>
          String(p.path),
        );
      const mPaths = await paths();
      expect(mPaths).toContain(authPage);
      expect(mPaths).toContain(extraP);
      expect(
        has(
          (await full.search(iKbId, "HMAC-SHA256 signatures", { mode: "bm25" }))
            .results,
          (h) => h.page === authPage,
        ),
      ).toBe(true);

      const rep = await full.post(kb(iKbId, "/import/okf"), {
        mode: "replace",
        files,
        commitMessage: "Replace with exported bundle",
      });
      expect([rep.mode, Number(rep.removedFiles)]).toEqual(["replace", 1]);
      const rPaths = await paths();
      expect(rPaths).toContain(authPage);
      expect(rPaths).not.toContain(extraP);

      await full.go("POST", kb(iKbId, "/import/okf"), 400, {
        mode: "merge",
        files: [{ path: "../evil.md", content: "# Evil" }],
      });
      const vKey = (
        await owner.createKey({
          name: "Import Viewer Key",
          role: "viewer",
          scopes: ["kb:read"],
        })
      ).secretKey;
      await anon.go(
        "POST",
        kb(iKbId, "/import/okf"),
        403,
        {
          mode: "merge",
          files: [{ path: "concepts/viewer-blocked.md", content: "# Blocked" }],
        },
        { token: vKey },
      );
    });

    test("POST /api/v1/kbs/:kbId/pages/move rewrites prose links, preserves fenced code blocks, migrates claims, updates search, and enforces 409/404", async () => {
      const mKbId = await mkKb(owner, "Page Move Link Rewrite KB");
      const setupP = "guides/setup.md",
        oldAuth = "drafts/old-auth.md",
        newAuth = "architecture/auth-v2.md",
        overviewP = "guides/overview.md";

      await seed(
        owner,
        mKbId,
        setupP,
        mdDoc(
          "运维手册",
          "Setup Guide",
          "Initial workspace setup instructions.",
          "Configure environment variables before booting the auth gateway.",
        ),
      );
      await seed(
        owner,
        mKbId,
        oldAuth,
        mdDoc(
          "架构设计",
          "Auth V2 Migration Spec",
          "Authentication v2 token rotation and verifier architecture.",
          "Follow [Setup Guide](../guides/setup.md) before enabling token rotation.\n\n## Tokens\n\nUnique auth-v2 migration sentinel qqq-move-sentinel-741.",
        ),
      );
      await seed(
        owner,
        mKbId,
        overviewP,
        mdDoc(
          "运维手册",
          "Platform Overview",
          "Overview linking to authentication docs and code examples.",
          "Read [Auth](../drafts/old-auth.md#tokens) for the full token contract.\n\n```markdown\nKeep literal example untouched: [Auth](../drafts/old-auth.md#tokens)\n```",
        ),
      );

      const moveSrcId = await owner.uploadSource(
        mKbId,
        "auth-v2-spec.txt",
        "Line 1: Auth v2 enforces rotating signing keys with 15 minute TTL.\nLine 2: Expired keys are rejected immediately.\n",
        "text/plain",
      );
      const addC = await full.post(kb(mKbId, "/pages/claims"), {
        path: oldAuth,
        operations: [
          {
            op: "add",
            statement:
              "Auth v2 enforces rotating signing keys with 15 minute TTL.",
            evidence: [{ resource: `doc://${moveSrcId}#L1-L2` }],
          },
        ],
      });
      const origClaimId = String(recs(addC.claims)[0]!.id);
      expect(origClaimId.length).toBeGreaterThan(0);

      const question = "Where is the token rotation policy?";
      const reply = {
        answer: "See the Auth V2 migration spec.",
        sourcePage: oldAuth,
      };
      const requests = kb(mKbId, "/requests");
      const faqs = kb(mKbId, "/faqs");
      const { request } = await full.post(requests, { question }, 201);
      await owner.post(`${requests}/${asRecord(request).id}/reply`, reply);
      await owner.post(faqs, { question, ...reply }, 201);
      const checkReferences = async (sourcePage: string | null) => {
        const answer = { answer: reply.answer, sourcePage };
        expect(recs((await full.get(requests)).items)[0]).toMatchObject(answer);
        expect(recs((await full.get(faqs)).items)[0]).toMatchObject(answer);
        const hit = recs((await full.search(mKbId, question)).results)[0]!;
        expect(hit.content).toBe(reply.answer);
        expect(hit.sources ?? []).toEqual(sourcePage ? [sourcePage] : []);
      };
      await checkReferences(oldAuth);
      const mv = await full.post(kb(mKbId, "/pages/move"), {
        fromPath: oldAuth,
        toPath: newAuth,
        rewriteLinks: true,
        commitMessage: "Promote old-auth draft to architecture/auth-v2",
      });
      expect([mv.kbId, mv.fromPath, mv.toPath]).toEqual([
        mKbId,
        oldAuth,
        newAuth,
      ]);
      expect(asArray(mv.rewrittenPages)).toContain(overviewP);
      await checkReferences(newAuth);

      const ovMd = await pageMd(full, mKbId, overviewP);
      expect(ovMd).toContain(
        "Read [Auth](../architecture/auth-v2.md#tokens) for the full token contract.",
      );
      expect(ovMd).toContain(
        "Keep literal example untouched: [Auth](../drafts/old-auth.md#tokens)",
      );

      const mvRes = await full.getPage(mKbId, newAuth);
      expect(String(asRecord(mvRes.page).markdown)).toContain(
        "[Setup Guide](../guides/setup.md)",
      );
      expect(has(mvRes.claims, (c) => c.id === origClaimId)).toBe(true);

      const hits = (
        await full.search(mKbId, "qqq-move-sentinel-741", { mode: "bm25" })
      ).results;
      expect(has(hits, (h) => h.page === newAuth)).toBe(true);
      expect(has(hits, (h) => h.page === oldAuth)).toBe(false);

      await full.go("POST", kb(mKbId, "/pages/move"), 409, {
        fromPath: newAuth,
        toPath: overviewP,
      });
      await full.go("POST", kb(mKbId, "/pages/move"), 404, {
        fromPath: "drafts/non-existent.md",
        toPath: "architecture/never-created.md",
      });
      await full.del(
        kb(mKbId, `/pages/content?path=${encodeURIComponent(newAuth)}`),
      );
      await checkReferences(null);
    });

    test("CLI smoke checks: kb --help lists import and page --help lists move", async () => {
      const env = cleanEnv();
      expect((await cliOk(["kb", "--help"], REPO_ROOT, env)).stdout).toContain(
        "import",
      );
      expect(
        (await cliOk(["page", "--help"], REPO_ROOT, env)).stdout,
      ).toContain("move");
    });

    test(
      "Wave 4 MCP full parity: kb_list_connector_plugins, kb_create, kb_compile, full external sync lifecycle, and URL secret redaction",
      { timeout: 45_000 },
      async () => {
        const seenAuthHeaders: string[] = [];
        const docMarkdown =
          "# MCP Sync Guide\n\n## Clearing Policy\n\nMCP-managed sync connections preserve imported sources when connections are deleted.\n";
        const up = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const authHeader = req.headers.get("authorization");
            if (authHeader) seenAuthHeaders.push(authHeader);
            const p = new URL(req.url).pathname;
            if (p === "/repos/acme/mcp-docs") {
              return Response.json({
                id: 501,
                name: "mcp-docs",
                full_name: "acme/mcp-docs",
                default_branch: "main",
                html_url: "https://github.com/acme/mcp-docs",
              });
            }
            if (p === "/repos/acme/mcp-docs/branches") {
              return Response.json([{ name: "main" }, { name: "release/v2" }]);
            }
            if (p === "/repos/acme/mcp-docs/commits/main") {
              return Response.json({ sha: "mcpsha001" });
            }
            if (p === "/repos/acme/mcp-docs/git/trees/mcpsha001") {
              return Response.json({
                sha: "mcpsha001",
                truncated: false,
                tree: [
                  {
                    path: "docs/mcp-sync.md",
                    type: "blob",
                    sha: "mcpblob001",
                    size: Buffer.byteLength(docMarkdown, "utf8"),
                  },
                ],
              });
            }
            if (p === "/repos/acme/mcp-docs/contents/docs/mcp-sync.md") {
              return Response.json({
                path: "docs/mcp-sync.md",
                sha: "mcpblob001",
                encoding: "base64",
                content: Buffer.from(docMarkdown, "utf8").toString("base64"),
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        const upOther = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch() {
            return Response.json({ ok: true });
          },
        });

        const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_FETCH;
        process.env.ALLOW_PRIVATE_NETWORK_FETCH = "true";

        try {
          const origin = `http://127.0.0.1:${up.port}`;
          const otherOrigin = `http://127.0.0.1:${upOther.port}`;

          const fullSyncKey = (
            await owner.createKey({
              name: "Wave 4 Full MCP Admin Key",
              role: "admin",
            })
          ).secretKey;
          const fullSync = createClient(baseUrl, { token: fullSyncKey });

          const emptyAllowedKey = (
            await owner.createKey({
              name: "Wave 4 Empty AllowedKbIds Key",
              role: "admin",
              scopes: ["kb:read", "kb:write"],
              allowedKbIds: [],
            })
          ).secretKey;
          const emptyAllowed = createClient(baseUrl, {
            token: emptyAllowedKey,
          });

          const callToolExpectError = async (
            client: ApiClient,
            name: string,
            args: Rec,
            q = "",
          ) => {
            const r = await client.mcp(
              "tools/call",
              { name, arguments: args },
              q,
            );
            expect(r.status).toBe(200);
            if (r.json?.error) {
              return {
                kind: "rpc" as const,
                rawText: JSON.stringify(r.json.error),
                body: asRecord(r.json.error),
              };
            }
            const res = asRecord(r.json?.result);
            expect(res.isError).toBe(true);
            const rawText = String(
              asRecord(asArray(res.content)[0]).text ?? "",
            );
            return {
              kind: "tool" as const,
              rawText,
              body: rawText.trim().startsWith("{")
                ? (JSON.parse(rawText) as Rec)
                : ({ message: rawText } as Rec),
            };
          };

          const pluginsRes = await fullSync.mcpTool(
            "kb_list_connector_plugins",
            {},
          );
          const pluginIds = recs(pluginsRes.plugins)
            .map((p) => String(p.id))
            .sort();
          expect(pluginIds).toEqual([
            "feishu",
            "github",
            "gitlab",
            "lark",
            "web-crawl",
          ]);
          await callToolExpectError(fullSync, "kb_list_connector_plugins", {
            unexpected: true,
          });

          const createdUnscoped = asRecord(
            (
              await fullSync.mcpTool("kb_create", {
                workspaceId: "ws-default",
                name: "MCP Unscoped Created KB",
                mode: "docs",
                language: "en",
              })
            ).kb,
          );
          const syncKbId = String(createdUnscoped.id);
          expect(syncKbId.startsWith("kb_")).toBe(true);
          expect(createdUnscoped.name).toBe("MCP Unscoped Created KB");

          const createdWsScoped = asRecord(
            (
              await fullSync.mcpTool(
                "kb_create",
                {
                  name: "MCP Workspace-Scoped Created KB",
                  mode: "hybrid",
                },
                "?workspaceId=ws-default",
              )
            ).kb,
          );
          expect(String(createdWsScoped.id).startsWith("kb_")).toBe(true);

          const singleKbCreateErr = await callToolExpectError(
            fullSync,
            "kb_create",
            { workspaceId: "ws-default", name: "Blocked Single KB Create" },
            `?kbId=${encodeURIComponent(kbAId)}`,
          );
          expect(singleKbCreateErr.body.status).toBe(403);

          const restrictedCreateErr = await callToolExpectError(
            kbAOnly,
            "kb_create",
            { workspaceId: "ws-default", name: "Blocked Restricted Create" },
          );
          expect(restrictedCreateErr.body.status).toBe(403);
          await kbAOnly.post(
            `${WS}/kbs`,
            { name: "Blocked Restricted REST Create" },
            403,
          );

          const emptyCreateErr = await callToolExpectError(
            emptyAllowed,
            "kb_create",
            {
              workspaceId: "ws-default",
              name: "Blocked Empty Allowlist Create",
            },
          );
          expect(emptyCreateErr.body.status).toBe(403);
          await emptyAllowed.post(
            `${WS}/kbs`,
            { name: "Blocked Empty Allowlist REST Create" },
            403,
          );

          const compileSrcId = await owner.uploadSource(
            syncKbId,
            "compile-target.md",
            "# Compile Target\n\n## Section\n\nSource queued for kb_compile verification.\n",
          );
          const compileRes = asRecord(
            (
              await fullSync.mcpTool("kb_compile", {
                kbId: syncKbId,
                type: "compile",
                mode: "full",
                compilerMode: "fallback",
                maxPages: 10,
                instructions: "Compile MCP target cleanly",
                force: false,
                sourceIds: [compileSrcId],
              })
            ).job,
          );
          expect(compileRes.kbId).toBe(syncKbId);
          expect(compileRes.status).toBe("pending");
          expect(compileRes.type).toBe("compile");

          const allowedCompileJob = asRecord(
            (
              await kbAOnly.mcpTool("kb_compile", {
                kbId: kbAId,
                mode: "incremental",
                compilerMode: "fallback",
              })
            ).job,
          );
          expect(allowedCompileJob.kbId).toBe(kbAId);
          expect(allowedCompileJob.status).toBe("pending");
          expect(allowedCompileJob.type).toBe("compile");

          const crossKbCompileErr = await callToolExpectError(
            kbAOnly,
            "kb_compile",
            { kbId: kbBId, mode: "full" },
          );
          expect(crossKbCompileErr.body.status).toBe(403);
          const singleEndpointCrossCompileErr = await callToolExpectError(
            fullSync,
            "kb_compile",
            { kbId: kbBId, mode: "full" },
            `?kbId=${encodeURIComponent(kbAId)}`,
          );
          expect(singleEndpointCrossCompileErr.body.status).toBe(403);

          const adHocTest = await fullSync.mcpTool("kb_sync_test", {
            kbId: syncKbId,
            type: "github",
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "mcp-docs",
              branch: "main",
              token: "ghp_mcp_adhoc_test_secret",
            },
          });
          expect(adHocTest.ok).toBe(true);
          expect(asRecord(adHocTest.details).repo).toBe("mcp-docs");

          const adHocBrowse = await fullSync.mcpTool("kb_sync_browse", {
            kbId: syncKbId,
            type: "github",
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "mcp-docs",
            },
            parentId: "__branches__",
          });
          expect(
            recs(adHocBrowse.items).some(
              (item) => item.kind === "branch" && item.name === "main",
            ),
          ).toBe(true);

          await callToolExpectError(fullSync, "kb_sync_upsert", {
            kbId: syncKbId,
            type: "github",
            name: "Invalid Status On Create",
            status: "paused",
            config: {
              baseUrl: origin,
              owner: "acme",
              repo: "mcp-docs",
              branch: "main",
            },
          });

          const savedSecret = "ghp_mcp_saved_secret_987654";
          const createdConn = asRecord(
            (
              await fullSync.mcpTool("kb_sync_upsert", {
                kbId: syncKbId,
                type: "github",
                name: "Zulu MCP GitHub",
                syncMode: "incremental",
                syncSchedule: "0 * * * *",
                autoCompile: true,
                autoGenerateScenarios: false,
                syncDeletions: true,
                config: {
                  baseUrl: origin,
                  owner: "acme",
                  repo: "mcp-docs",
                  branch: "main",
                  pathPrefixes: ["docs"],
                  token: savedSecret,
                },
              })
            ).connection,
          );
          const connId = String(createdConn.id);
          expect(createdConn.name).toBe("Zulu MCP GitHub");
          expect(createdConn.autoCompile).toBe(true);
          expect(createdConn.syncDeletions).toBe(true);
          expect(createdConn.syncSchedule).toBe("0 * * * *");
          expect(asRecord(createdConn.configSummary).hasToken).toBe(true);
          expect(JSON.stringify(createdConn)).not.toContain(savedSecret);

          const savedTest = await fullSync.mcpTool("kb_sync_test", {
            kbId: syncKbId,
            connectionId: connId,
          });
          expect(savedTest.ok).toBe(true);

          const savedBrowse = await fullSync.mcpTool("kb_sync_browse", {
            kbId: syncKbId,
            connectionId: connId,
            parentId: "__branches__",
          });
          expect(
            recs(savedBrowse.items).some(
              (item) => item.kind === "branch" && item.name === "release/v2",
            ),
          ).toBe(true);

          await callToolExpectError(fullSync, "kb_sync_test", {
            kbId: syncKbId,
            connectionId: connId,
            type: "github",
            config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
          });
          await callToolExpectError(fullSync, "kb_sync_browse", {
            kbId: syncKbId,
            connectionId: connId,
            type: "github",
            config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
          });

          await callToolExpectError(fullSync, "kb_sync_upsert", {
            kbId: syncKbId,
            connectionId: connId,
            type: "github",
            name: "Should Reject Type On Update",
          });
          await callToolExpectError(fullSync, "kb_sync_upsert", {
            kbId: syncKbId,
            connectionId: connId,
          });
          const syncKbQuery = `?kbId=${encodeURIComponent(syncKbId)}`;
          const strictCases: Array<[string, Rec, Rec]> = [
            ["kb_list_connector_plugins", { foo: "bar" }, { foo: "bar" }],
            [
              "kb_create",
              {
                workspaceId: "ws-default",
                name: "Strict Reject KB",
                foo: "bar",
              },
              {
                workspaceId: "ws-default",
                name: "Strict Reject KB",
                foo: "bar",
              },
            ],
            [
              "kb_compile",
              { kbId: syncKbId, mode: "full", foo: "bar" },
              { mode: "full", foo: "bar" },
            ],
            ["kb_sync_list", { kbId: syncKbId, foo: "bar" }, { foo: "bar" }],
            [
              "kb_sync_upsert",
              {
                kbId: syncKbId,
                connectionID: connId,
                type: "github",
                name: "Typo Should Not Create",
                config: {
                  baseUrl: origin,
                  owner: "acme",
                  repo: "mcp-docs",
                  branch: "main",
                },
              },
              {
                connectionID: connId,
                type: "github",
                name: "Typo Should Not Create Scoped",
                config: {
                  baseUrl: origin,
                  owner: "acme",
                  repo: "mcp-docs",
                  branch: "main",
                },
              },
            ],
            [
              "kb_sync_upsert",
              {
                kbId: syncKbId,
                connectionId: connId,
                name: "Extra",
                foo: "bar",
              },
              { connectionId: connId, name: "Extra", foo: "bar" },
            ],
            [
              "kb_sync_test",
              {
                kbId: syncKbId,
                connectionID: connId,
                type: "github",
                config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
              },
              {
                connectionID: connId,
                type: "github",
                config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
              },
            ],
            [
              "kb_sync_test",
              { kbId: syncKbId, connectionId: connId, foo: "bar" },
              { connectionId: connId, foo: "bar" },
            ],
            [
              "kb_sync_browse",
              {
                kbId: syncKbId,
                connectionID: connId,
                type: "github",
                config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
              },
              {
                connectionID: connId,
                type: "github",
                config: { baseUrl: origin, owner: "acme", repo: "mcp-docs" },
              },
            ],
            [
              "kb_sync_browse",
              { kbId: syncKbId, connectionId: connId, foo: "bar" },
              { connectionId: connId, foo: "bar" },
            ],
            [
              "kb_sync_run",
              { kbId: syncKbId, connectionId: connId, foo: "bar" },
              { connectionId: connId, foo: "bar" },
            ],
            [
              "kb_sync_logs",
              { kbId: syncKbId, connectionId: connId, foo: "bar" },
              { connectionId: connId, foo: "bar" },
            ],
            [
              "kb_sync_delete",
              { kbId: syncKbId, connectionId: connId, foo: "bar" },
              { connectionId: connId, foo: "bar" },
            ],
          ];
          const connsBeforeStrict = recs(
            (await fullSync.mcpTool("kb_sync_list", { kbId: syncKbId }))
              .connections,
          ).map((c) => String(c.id));
          for (const [toolName, unscopedArgs, scopedArgs] of strictCases) {
            const unscopedErr = await callToolExpectError(
              fullSync,
              toolName,
              unscopedArgs,
            );
            expect(unscopedErr.rawText).toMatch(
              /Unrecognized key|Input validation error/iu,
            );
            const scopedErr = await callToolExpectError(
              fullSync,
              toolName,
              scopedArgs,
              syncKbQuery,
            );
            expect(scopedErr.rawText).toMatch(
              /Unrecognized key|Input validation error/iu,
            );
          }
          const missingUnscopedErr = await callToolExpectError(
            fullSync,
            "kb_sync_upsert",
            {
              kbId: syncKbId,
              connectionId: "sync_missing_404_unscoped",
              name: "Should Not Create Replacement",
            },
          );
          expect(missingUnscopedErr.body.status).toBe(404);
          const missingScopedErr = await callToolExpectError(
            fullSync,
            "kb_sync_upsert",
            {
              connectionId: "sync_missing_404_scoped",
              name: "Should Not Create Replacement Scoped",
            },
            syncKbQuery,
          );
          expect(missingScopedErr.body.status).toBe(404);
          const connsAfterStrict = recs(
            (await fullSync.mcpTool("kb_sync_list", { kbId: syncKbId }))
              .connections,
          ).map((c) => String(c.id));
          expect(connsAfterStrict).toEqual(connsBeforeStrict);
          const destChangeErr = await callToolExpectError(
            fullSync,
            "kb_sync_upsert",
            {
              kbId: syncKbId,
              connectionId: connId,
              config: { baseUrl: otherOrigin },
            },
          );
          expect(destChangeErr.body.status).toBe(400);
          expect(destChangeErr.rawText).toContain("Explicit credentials");

          const renamedConn = asRecord(
            (
              await fullSync.mcpTool("kb_sync_upsert", {
                kbId: syncKbId,
                connectionId: connId,
                name: "Zulu MCP Renamed",
              })
            ).connection,
          );
          expect(renamedConn.name).toBe("Zulu MCP Renamed");
          expect(renamedConn.autoCompile).toBe(true);
          expect(renamedConn.syncDeletions).toBe(true);
          expect(renamedConn.syncSchedule).toBe("0 * * * *");
          expect(asRecord(renamedConn.configSummary).hasToken).toBe(true);

          const updatedConn = asRecord(
            (
              await fullSync.mcpTool("kb_sync_upsert", {
                kbId: syncKbId,
                connectionId: connId,
                autoCompile: false,
                autoGenerateScenarios: true,
                syncDeletions: false,
                syncSchedule: null,
                config: { pathPrefixes: ["docs"] },
              })
            ).connection,
          );
          expect(updatedConn.name).toBe("Zulu MCP Renamed");
          expect(updatedConn.autoCompile).toBe(false);
          expect(updatedConn.autoGenerateScenarios).toBe(true);
          expect(updatedConn.syncDeletions).toBe(false);
          expect(updatedConn.syncSchedule).toBeNull();
          expect(asRecord(updatedConn.configSummary).hasToken).toBe(true);

          seenAuthHeaders.length = 0;
          expect(
            (
              await fullSync.mcpTool("kb_sync_test", {
                kbId: syncKbId,
                connectionId: connId,
              })
            ).ok,
          ).toBe(true);
          expect(seenAuthHeaders).toContain(`Bearer ${savedSecret}`);

          const secondConnId = String(
            asRecord(
              (
                await fullSync.mcpTool("kb_sync_upsert", {
                  kbId: syncKbId,
                  type: "web-crawl",
                  name: "Alpha Crawl Connection",
                  autoCompile: false,
                  config: {
                    seedUrls: [`${origin}/docs/index.html`],
                    maxDepth: 0,
                    maxPages: 5,
                  },
                })
              ).connection,
            ).id,
          );

          const filteredList = await fullSync.mcpTool("kb_sync_list", {
            kbId: syncKbId,
            q: "Renamed",
          });
          expect(recs(filteredList.connections).map((c) => c.id)).toEqual([
            connId,
          ]);

          const listPage1 = await fullSync.mcpTool("kb_sync_list", {
            kbId: syncKbId,
            sortBy: "name",
            sortOrder: "asc",
            page: 1,
            pageSize: 1,
          });
          expect(recs(listPage1.connections).map((c) => c.id)).toEqual([
            secondConnId,
          ]);
          expect(asRecord(listPage1.pagination).total).toBe(2);
          expect(asRecord(listPage1.pagination).hasNext).toBe(true);

          const listPage2 = await fullSync.mcpTool("kb_sync_list", {
            kbId: syncKbId,
            sortBy: "name",
            sortOrder: "asc",
            page: 2,
            pageSize: 1,
          });
          expect(recs(listPage2.connections).map((c) => c.id)).toEqual([
            connId,
          ]);
          expect(asRecord(listPage2.pagination).hasNext).toBe(false);

          const run1 = await fullSync.mcpTool("kb_sync_run", {
            kbId: syncKbId,
            connectionId: connId,
            syncMode: "full",
          });
          expect(asRecord(run1.syncRun).status).toBe("success");
          expect(asRecord(run1.syncRun).itemsAdded).toBe(1);
          expect(run1.compileJob).toBeNull();

          const run2 = await fullSync.mcpTool("kb_sync_run", {
            kbId: syncKbId,
            connectionId: connId,
            syncMode: "incremental",
          });
          expect(asRecord(run2.syncRun).status).toBe("success");
          expect(asRecord(run2.syncRun).itemsAdded).toBe(0);
          expect(asRecord(run2.syncRun).itemsSkipped).toBe(1);

          const logsPage1 = await fullSync.mcpTool("kb_sync_logs", {
            kbId: syncKbId,
            connectionId: connId,
            page: 1,
            pageSize: 1,
          });
          expect(recs(logsPage1.logs)).toHaveLength(1);
          expect(asRecord(logsPage1.pagination).total).toBe(2);
          expect(asRecord(logsPage1.pagination).hasNext).toBe(true);

          const logsPage2 = await fullSync.mcpTool("kb_sync_logs", {
            kbId: syncKbId,
            connectionId: connId,
            page: 2,
            pageSize: 1,
          });
          expect(recs(logsPage2.logs)).toHaveLength(1);
          expect(asRecord(logsPage2.pagination).hasNext).toBe(false);

          const opsBeforeDelete = recs(
            (
              await fullSync.mcpTool("kb_sync_provision_status", {
                workspaceId: "ws-default",
                connectionId: connId,
              })
            ).operations,
          );
          expect(opsBeforeDelete.length).toBeGreaterThanOrEqual(1);

          const sourcesBeforeDelete = recs(
            (await fullSync.get(kb(syncKbId, "/sources"))).sources,
          ).filter((s) => String(s.uri ?? "").includes("docs/mcp-sync.md"));
          expect(sourcesBeforeDelete).toHaveLength(1);

          const deleted = await fullSync.mcpTool("kb_sync_delete", {
            kbId: syncKbId,
            connectionId: connId,
          });
          expect(deleted).toEqual({ deleted: true });

          expect(await runtime.db.countSyncRunLogs(connId)).toBe(0);
          const opsAfterDelete = recs(
            (
              await fullSync.mcpTool("kb_sync_provision_status", {
                workspaceId: "ws-default",
                connectionId: connId,
              })
            ).operations,
          );
          expect(opsAfterDelete).toHaveLength(0);

          const sourcesAfterDelete = recs(
            (await fullSync.get(kb(syncKbId, "/sources"))).sources,
          ).filter((s) => String(s.uri ?? "").includes("docs/mcp-sync.md"));
          expect(sourcesAfterDelete).toHaveLength(1);

          const urlSecretPw = "url_secret_password_999111";
          const urlSecretTok = "url_secret_query_token_888222";
          const redactedBrowseErr = await callToolExpectError(
            fullSync,
            "kb_sync_browse",
            {
              kbId: syncKbId,
              type: "github",
              config: {
                baseUrl: `http://alice:${urlSecretPw}@127.0.0.1:1/api?access_token=${urlSecretTok}`,
                owner: "acme",
                repo: "mcp-docs",
              },
            },
          );
          expect(redactedBrowseErr.rawText).not.toContain(urlSecretPw);
          expect(redactedBrowseErr.rawText).not.toContain(urlSecretTok);

          const redactedTestRes = await fullSync.mcpTool("kb_sync_test", {
            kbId: syncKbId,
            type: "web-crawl",
            config: {
              seedUrls: [
                `https://bob:${urlSecretPw}@example.com/docs?api_key=${urlSecretTok}`,
              ],
            },
          });
          expect(redactedTestRes.ok).toBe(false);
          expect(JSON.stringify(redactedTestRes)).not.toContain(urlSecretPw);
          expect(JSON.stringify(redactedTestRes)).not.toContain(urlSecretTok);
        } finally {
          if (prevAllowPrivate === undefined) {
            delete process.env.ALLOW_PRIVATE_NETWORK_FETCH;
          } else {
            process.env.ALLOW_PRIVATE_NETWORK_FETCH = prevAllowPrivate;
          }
          up.stop(true);
          upOther.stop(true);
        }
      },
    );
  },
);
