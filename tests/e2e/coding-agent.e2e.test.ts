import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createServerRuntime,
  type ServerRuntime,
} from "../../apps/server/src/app.js";
import { loadConfig } from "../../apps/server/src/config.js";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const CLI_DIST_ENTRY = path.join(REPO_ROOT, "apps/cli/dist/index.js");
const PROD_SECRET = "e2e-coding-agent-strong-secret-0123456789abcdef";
const MCP_HEADERS = { Accept: "application/json, text/event-stream" };

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected JSON object, got ${typeof value}`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected JSON array, got ${typeof value}`);
  }
  return value;
}

function extractSessionCookie(headers: Headers): string {
  for (const header of headers.getSetCookie()) {
    const match = /(okf_session=[^;]+)/u.exec(header);
    if (match?.[1]) return match[1];
  }
  const single = headers.get("set-cookie");
  if (single) {
    const match = /(okf_session=[^;]+)/u.exec(single);
    if (match?.[1]) return match[1];
  }
  throw new Error("Expected okf_session Set-Cookie header");
}

async function httpRequest(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    origin?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{
  status: number;
  headers: Headers;
  text: string;
  json: Record<string, unknown> | null;
}> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }
  if (options.origin !== undefined) {
    headers.Origin = options.origin;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text.trim().startsWith("{")) {
    json = JSON.parse(text) as Record<string, unknown>;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function mcpRpc(
  baseUrl: string,
  token: string,
  method: string,
  params?: Record<string, unknown>,
  queryString = "",
): Promise<{
  status: number;
  json: Record<string, unknown> | null;
}> {
  const res = await httpRequest(baseUrl, `/mcp${queryString}`, {
    method: "POST",
    token,
    headers: MCP_HEADERS,
    body: {
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100_000) + 1,
      method,
      ...(params !== undefined ? { params } : {}),
    },
  });
  return { status: res.status, json: res.json };
}

function parseToolPayload(
  rpcJson: Record<string, unknown> | null,
): Record<string, unknown> {
  const result = asRecord(rpcJson?.result);
  expect(result.isError).not.toBe(true);
  const firstContent = asRecord(asArray(result.content)[0]);
  return JSON.parse(String(firstContent.text)) as Record<string, unknown>;
}

function buildAuthPageMarkdown(
  options: {
    status?: "draft" | "stable";
    extraNote?: string;
    includeBrokenLink?: boolean;
  } = {},
): string {
  const status = options.status ?? "stable";
  const repeatedDetail = Array.from(
    { length: 12 },
    (_, idx) =>
      `Validation rule ${idx + 1}: verify HMAC-SHA256 signature, issuer claim, and expiration skew window before granting token access.`,
  ).join(" ");
  const brokenLinkLine = options.includeBrokenLink
    ? "\nSee also [Missing Runbook](../runbooks/does-not-exist.md).\n"
    : "";
  const extraLine = options.extraNote ? `\n${options.extraNote}\n` : "";

  return `---
type: 架构设计
title: Authentication Flow
description: Token validation, session lifecycle, and rotation contracts.
status: ${status}
sources:
  - resource: repo://src/auth.ts
---

# Authentication Flow

Primary authentication architecture covering JWT issuance and verification.
See [Signing Secret Rollover](../runbooks/key-rollover.md) for key rollover steps.${brokenLinkLine}${extraLine}
## Token Validation

The token validator in \`src/auth.ts\` verifies HMAC-SHA256 signatures and rejects expired tokens.
${repeatedDetail}

## Session Lifecycle

Active sessions bind user identity to scoped workspaces and refresh cookies on sliding expiration.
${repeatedDetail}
`;
}

function buildRolloverRunbookMarkdown(): string {
  const padding = Array.from(
    { length: 10 },
    (_, idx) =>
      `Rollover step ${idx + 1}: publish secondary signing secret, drain prior sessions, and verify audit log entries.`,
  ).join(" ");
  return `---
type: 运维手册
title: Signing Secret Rollover
description: Operational steps for rotating signing secrets without downtime.
status: draft
---

# Signing Secret Rollover

## Rollover Steps

Generate a new signing secret, enable dual-key verification, and retire the previous key after TTL expiry.
${padding}

## Recovery

If verification spikes fail after rollover, immediately restore the previous active secret key.
`;
}

function buildBillingPageMarkdown(): string {
  return `---
type: 业务概念
title: Billing Token Accounting
description: Metered token billing and authentication quota ledger.
status: draft
---

# Billing Token Accounting

## Token Metering

This billing ledger tracks token usage, authentication quota alerts, and invoice reconciliation across workspaces.
Token validation errors are recorded as zero-cost events in the billing stream.
`;
}

describe("Coding-Agent Capabilities E2E (Wave A + Wave B)", () => {
  let runtime: ServerRuntime | null = null;
  let httpServer: ReturnType<typeof Bun.serve> | null = null;
  let baseUrl = "";

  let ownerCookie = "";
  let fullApiKey = "";
  let kbAOnlyKey = "";

  let kbAId = "";
  let kbBId = "";
  let docSourceId = "";
  let authClaimId = "";
  let legacyClaimId = "";
  let prevAllowLocalGit: string | undefined;

  const authPagePath = "architecture/auth-flow.md";
  const runbookPagePath = "runbooks/key-rollover.md";
  const billingPagePath = "concepts/billing-ledger.md";
  const isolatedPagePath = "architecture/isolated-secret.md";

  beforeAll(async () => {
    prevAllowLocalGit = process.env.ALLOW_LOCAL_GIT_PATHS;
    process.env.ALLOW_LOCAL_GIT_PATHS = "true";
    const dataDir = createTempDir("okfkb-coding-agent-e2e-");
    const sampleRepoDir = createTempDir("okfkb-coding-agent-repo-");
    mkdirSync(path.join(sampleRepoDir, "src"), { recursive: true });
    writeFileSync(
      path.join(sampleRepoDir, "src/auth.ts"),
      Array.from(
        { length: 30 },
        (_, idx) =>
          `export const authLine${idx + 1} = "verify-hmac-sha256-line-${idx + 1}";`,
      ).join("\n") + "\n",
    );
    writeFileSync(
      path.join(sampleRepoDir, "src/legacy-session.ts"),
      Array.from(
        { length: 12 },
        (_, idx) =>
          `export const legacyLine${idx + 1} = "cookie-fallback-${idx + 1}";`,
      ).join("\n") + "\n",
    );
    for (const gitArgs of [
      ["init"],
      ["config", "user.email", "ci@coding-agent.test"],
      ["config", "user.name", "CI Bot"],
      ["add", "."],
      ["commit", "-m", "Seed sample repo"],
    ]) {
      const proc = Bun.spawnSync(["git", ...gitArgs], {
        cwd: sampleRepoDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proc.exitCode).toBe(0);
    }
    const config = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: dataDir,
      API_KEY_SECRET: PROD_SECRET,
      TRUST_PROXY: "true",
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
    });
    runtime = await createServerRuntime(config);
    httpServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: runtime.app.fetch,
    });
    baseUrl = `http://127.0.0.1:${httpServer.port}`;

    const setupRes = await httpRequest(baseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.2" },
      body: {
        email: "owner@coding-agent.test",
        name: "Platform Owner",
        password: "OwnerPassword123!",
        workspaceName: "Coding Agent Workspace",
      },
    });
    expect(setupRes.status).toBe(201);
    ownerCookie = extractSessionCookie(setupRes.headers);

    const kbARes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Core Platform KB",
          description: "Architecture and runbooks for core services",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbARes.status).toBe(201);
    kbAId = String(asRecord(kbARes.json?.kb).id);

    const kbBRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Restricted Security KB",
          description: "Isolated KB for RBAC boundary verification",
          mode: "docs",
          language: "zh-CN",
        },
      },
    );
    expect(kbBRes.status).toBe(201);
    kbBId = String(asRecord(kbBRes.json?.kb).id);

    const fullKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Full Coding Agent Key",
          role: "admin",
          scopes: ["kb:read", "kb:write", "kb:admin"],
        },
      },
    );
    expect(fullKeyRes.status).toBe(201);
    fullApiKey = String(fullKeyRes.json?.secretKey);

    const scopedKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "KB-A Only Agent Key",
          role: "editor",
          scopes: ["kb:read", "kb:write"],
          allowedKbIds: [kbAId],
        },
      },
    );
    expect(scopedKeyRes.status).toBe(201);
    kbAOnlyKey = String(scopedKeyRes.json?.secretKey);

    const seedPages: Array<{ kbId: string; path: string; markdown: string }> = [
      {
        kbId: kbAId,
        path: authPagePath,
        markdown: buildAuthPageMarkdown({ status: "stable" }),
      },
      {
        kbId: kbAId,
        path: runbookPagePath,
        markdown: buildRolloverRunbookMarkdown(),
      },
      {
        kbId: kbAId,
        path: billingPagePath,
        markdown: buildBillingPageMarkdown(),
      },
      {
        kbId: kbBId,
        path: isolatedPagePath,
        markdown: `---
type: 架构设计
title: Isolated Secret Spec
description: Restricted architecture page in KB B.
status: stable
---

# Isolated Secret Spec

## Secret Handling

Only principals allowed on KB B can read this token specification.
`,
      },
    ];

    for (const item of seedPages) {
      const res = await httpRequest(
        baseUrl,
        `/api/v1/kbs/${item.kbId}/pages/content`,
        {
          method: "PUT",
          cookie: ownerCookie,
          origin: baseUrl,
          body: {
            path: item.path,
            markdown: item.markdown,
            message: `Seed ${item.path}`,
          },
        },
      );
      expect(res.status).toBe(200);
    }

    const sourceRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/sources`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          type: "upload",
          name: "auth-spec.txt",
          filename: "auth-spec.txt",
          mimeType: "text/plain",
          content:
            "Line 1: HMAC-SHA256 signatures must validate issuer and expiry.\nLine 2: Refresh tokens rotate on every renewal.\nLine 3: Audit logs capture every key rollover.\n",
        },
      },
    );
    expect(sourceRes.status).toBe(201);
    docSourceId = String(asRecord(sourceRes.json?.source).id);

    const gitSourceRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/sources`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          type: "git",
          name: "core-service-repo",
          uri: sampleRepoDir,
        },
      },
    );
    expect(gitSourceRes.status).toBe(201);

    const claimsRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/claims`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: authPagePath,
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
        },
      },
    );
    expect(claimsRes.status).toBe(200);
    const createdClaims = asArray(claimsRes.json?.claims).map(asRecord);
    authClaimId = String(
      createdClaims.find((c) => String(c.statement).includes("HMAC-SHA256"))
        ?.id ?? "",
    );
    legacyClaimId = String(
      createdClaims.find((c) => String(c.statement).includes("Legacy session"))
        ?.id ?? "",
    );
    expect(authClaimId.length).toBeGreaterThan(0);
    expect(legacyClaimId.length).toBeGreaterThan(0);
  }, 30_000);

  afterAll(async () => {
    if (prevAllowLocalGit === undefined) {
      delete process.env.ALLOW_LOCAL_GIT_PATHS;
    } else {
      process.env.ALLOW_LOCAL_GIT_PATHS = prevAllowLocalGit;
    }
    httpServer?.stop(true);
    httpServer = null;
    if (runtime) {
      await runtime.close();
      runtime = null;
    }
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  test("POST /api/v1/read/batch returns multi-page content, enforces maxTokens truncation, and isolates allowedKbIds", async () => {
    const fullBatch = await httpRequest(baseUrl, "/api/v1/read/batch", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        items: [
          {
            kbId: kbAId,
            page: authPagePath,
            sections: ["token-validation"],
            includeProvenance: true,
          },
          {
            kbId: kbAId,
            page: runbookPagePath,
          },
          {
            kbId: kbAId,
            page: billingPagePath,
          },
        ],
        maxTokens: 12_000,
      },
    });
    expect(fullBatch.status).toBe(200);
    const fullItems = asArray(fullBatch.json?.items).map(asRecord);
    expect(fullItems.length).toBeGreaterThanOrEqual(3);
    expect(Number(fullBatch.json?.totalTokens)).toBeGreaterThan(0);
    expect(fullBatch.json?.truncated).toBe(false);
    expect(fullBatch.json?.omittedCount).toBe(0);
    const authItem = fullItems.find((entry) => entry.page === authPagePath);
    expect(authItem).toBeDefined();
    expect(asArray(authItem?.claims).length).toBeGreaterThanOrEqual(1);

    const tightBatch = await httpRequest(baseUrl, "/api/v1/read/batch", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        items: [
          { kbId: kbAId, page: authPagePath },
          { kbId: kbAId, page: runbookPagePath },
          { kbId: kbAId, page: billingPagePath },
        ],
        maxTokens: 220,
      },
    });
    expect(tightBatch.status).toBe(200);
    expect(Number(tightBatch.json?.totalTokens)).toBeLessThanOrEqual(220);
    expect(tightBatch.json?.truncated).toBe(true);
    expect(
      Number(tightBatch.json?.omittedCount) > 0 ||
        asArray(tightBatch.json?.items)
          .map(asRecord)
          .some((item) => item.truncated === true),
    ).toBe(true);

    const forbiddenBatch = await httpRequest(baseUrl, "/api/v1/read/batch", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        items: [{ kbId: kbBId, page: isolatedPagePath }],
      },
    });
    expect(forbiddenBatch.status).toBe(403);
  });

  test("POST /api/v1/context/pack ranks file_match above search_match, includes 1-hop neighbors, respects maxTokens, and enforces allowedKbIds", async () => {
    const packRes = await httpRequest(baseUrl, "/api/v1/context/pack", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        kbId: kbAId,
        query: "token billing authentication",
        activeFiles: ["src/auth.ts"],
        maxTokens: 6000,
        includeGraphNeighbors: true,
        includeProvenance: true,
      },
    });
    expect(packRes.status).toBe(200);
    const matchedPages = asArray(packRes.json?.matchedPages).map(asRecord);
    expect(matchedPages.length).toBeGreaterThanOrEqual(2);
    expect(matchedPages[0]?.page).toBe(authPagePath);
    expect(matchedPages[0]?.reason).toBe("file_match");

    const lexicalHitIndex = matchedPages.findIndex(
      (entry) => entry.page === billingPagePath,
    );
    expect(lexicalHitIndex).toBeGreaterThan(0);
    expect(matchedPages[lexicalHitIndex]?.reason).toBe("search_match");

    const neighborPages = asArray(packRes.json?.neighborPages).map(asRecord);
    expect(neighborPages.some((entry) => entry.page === runbookPagePath)).toBe(
      true,
    );
    expect(String(packRes.json?.packedMarkdown)).toContain(
      "Authentication Flow",
    );

    const diffPackRes = await httpRequest(baseUrl, "/api/v1/context/pack", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        kbId: kbAId,
        query: "token",
        gitDiff: [
          "diff --git a/src/auth.ts b/src/auth.ts",
          "--- a/src/auth.ts",
          "+++ b/src/auth.ts",
          "@@ -12,4 +12,4 @@",
          "-  return verifyOld(token);",
          "+  return verifyHmac(token);",
        ].join("\n"),
        maxTokens: 300,
        includeGraphNeighbors: true,
      },
    });
    expect(diffPackRes.status).toBe(200);
    const diffBudget = asRecord(diffPackRes.json?.budget);
    expect(Number(diffBudget.maxTokens)).toBe(300);
    expect(Number(diffBudget.usedTokens)).toBeLessThanOrEqual(300);
    const diffMatched = asArray(diffPackRes.json?.matchedPages).map(asRecord);
    expect(diffMatched[0]?.page).toBe(authPagePath);
    expect(diffMatched[0]?.reason).toBe("file_match");

    const forbiddenPack = await httpRequest(baseUrl, "/api/v1/context/pack", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        kbId: kbBId,
        query: "token",
      },
    });
    expect(forbiddenPack.status).toBe(403);
  });

  test("Full MCP protocol over /mcp: 18 tools, 4 resource templates, 4 prompts, and unauthorized KB rejection", async () => {
    const toolsListRes = await mcpRpc(baseUrl, kbAOnlyKey, "tools/list");
    expect(toolsListRes.status).toBe(200);
    const toolNames = asArray(asRecord(toolsListRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(toolNames).toEqual([
      "kb_ask",
      "kb_begin",
      "kb_check_diff",
      "kb_compile_status",
      "kb_context",
      "kb_finish",
      "kb_ingest_source",
      "kb_inspect_page_claims",
      "kb_list_kbs",
      "kb_list_proposals",
      "kb_list_workspaces",
      "kb_next_page",
      "kb_propose_page",
      "kb_read",
      "kb_read_batch",
      "kb_search",
      "kb_submit_page",
      "kb_submit_plan",
    ]);

    const readBatchCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_read_batch",
      arguments: {
        items: [
          { kbId: kbAId, page: authPagePath, sections: ["token-validation"] },
          { kbId: kbAId, page: billingPagePath },
        ],
        maxTokens: 4000,
      },
    });
    expect(readBatchCall.status).toBe(200);
    const readBatchPayload = parseToolPayload(readBatchCall.json);
    expect(asArray(readBatchPayload.items).length).toBeGreaterThanOrEqual(2);

    const contextCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_context",
      arguments: {
        kbId: kbAId,
        query: "token",
        activeFiles: ["src/auth.ts"],
        maxTokens: 2000,
      },
    });
    expect(contextCall.status).toBe(200);
    const contextPayload = parseToolPayload(contextCall.json);
    expect(String(contextPayload.packedMarkdown)).toContain(
      "Authentication Flow",
    );

    const proposeCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_propose_page",
      arguments: {
        kbId: kbAId,
        path: runbookPagePath,
        markdown: `${buildRolloverRunbookMarkdown()}\n## Verification\n\nVerify active key metrics after rollover.\n`,
        summary: "Add post-rotation verification section via MCP",
      },
    });
    expect(proposeCall.status).toBe(200);
    const proposePayload = parseToolPayload(proposeCall.json);
    const mcpProposal = asRecord(proposePayload.proposal);
    expect(mcpProposal.status).toBe("open");
    expect(String(mcpProposal.diffText)).toContain("+## Verification");

    const listProposalsCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_list_proposals",
      arguments: {
        kbId: kbAId,
        status: "open",
      },
    });
    expect(listProposalsCall.status).toBe(200);
    const listProposalsPayload = parseToolPayload(listProposalsCall.json);
    expect(
      asArray(listProposalsPayload.items)
        .map(asRecord)
        .some((item) => item.id === mcpProposal.id),
    ).toBe(true);

    const checkDiffCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_check_diff",
      arguments: {
        kbId: kbAId,
        gitDiff: [
          "diff --git a/src/auth.ts b/src/auth.ts",
          "--- a/src/auth.ts",
          "+++ b/src/auth.ts",
          "@@ -15,3 +15,3 @@",
          "-  validateOld();",
          "+  validateNew();",
        ].join("\n"),
        includePrompt: true,
      },
    });
    expect(checkDiffCall.status).toBe(200);
    const checkDiffPayload = parseToolPayload(checkDiffCall.json);
    expect(checkDiffPayload.hasDrift).toBe(true);
    expect(String(checkDiffPayload.repairPrompt ?? "").length).toBeGreaterThan(
      20,
    );

    const templatesRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "resources/templates/list",
    );
    expect(templatesRes.status).toBe(200);
    const templateUris = asArray(
      asRecord(templatesRes.json?.result).resourceTemplates,
    )
      .map((entry) => String(asRecord(entry).uriTemplate))
      .sort();
    expect(templateUris).toEqual([
      "okf://kbs/{kbId}/claims/{+path}",
      "okf://kbs/{kbId}/graph",
      "okf://kbs/{kbId}/index",
      "okf://kbs/{kbId}/pages/{+path}",
    ]);

    const resourceChecks: Array<{ uri: string; expectedSubstring: string }> = [
      {
        uri: `okf://kbs/${kbAId}/index`,
        expectedSubstring: "architecture/",
      },
      {
        uri: `okf://kbs/${kbAId}/pages/${authPagePath}`,
        expectedSubstring: "# Authentication Flow",
      },
      {
        uri: `okf://kbs/${kbAId}/graph`,
        expectedSubstring: "architecture/auth-flow",
      },
      {
        uri: `okf://kbs/${kbAId}/claims/${authPagePath}`,
        expectedSubstring: authClaimId,
      },
    ];
    for (const check of resourceChecks) {
      const readRes = await mcpRpc(baseUrl, kbAOnlyKey, "resources/read", {
        uri: check.uri,
      });
      expect(readRes.status).toBe(200);
      const contents = asArray(asRecord(readRes.json?.result).contents).map(
        asRecord,
      );
      expect(contents.length).toBe(1);
      expect(String(contents[0]?.text)).toContain(check.expectedSubstring);
    }

    const deniedResourceRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "resources/read",
      {
        uri: `okf://kbs/${kbBId}/pages/${isolatedPagePath}`,
      },
    );
    expect(deniedResourceRes.status).toBe(200);
    expect(deniedResourceRes.json?.error).toBeDefined();

    const promptsListRes = await mcpRpc(baseUrl, kbAOnlyKey, "prompts/list");
    expect(promptsListRes.status).toBe(200);
    const promptNames = asArray(asRecord(promptsListRes.json?.result).prompts)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(promptNames).toEqual([
      "kb-debug-trace",
      "kb-orient-task",
      "kb-review-diff",
      "kb-update-docs",
    ]);

    const promptCalls: Array<{
      name: string;
      arguments: Record<string, string>;
    }> = [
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
    ];
    for (const promptCall of promptCalls) {
      const promptRes = await mcpRpc(
        baseUrl,
        kbAOnlyKey,
        "prompts/get",
        promptCall,
      );
      expect(promptRes.status).toBe(200);
      const messages = asArray(asRecord(promptRes.json?.result).messages).map(
        asRecord,
      );
      expect(messages.length).toBeGreaterThan(0);
      const content = asRecord(messages[0]?.content);
      expect(String(content.text ?? "").length).toBeGreaterThan(40);
    }
  });

  test("Proposal approval flow, stable page protection, rejection, conflict detection, and force override", async () => {
    const patchRes = await httpRequest(baseUrl, `/api/v1/kbs/${kbAId}`, {
      method: "PATCH",
      cookie: ownerCookie,
      origin: baseUrl,
      body: { protectStablePages: true },
    });
    expect(patchRes.status).toBe(200);
    expect(asRecord(patchRes.json?.kb).protectStablePages).toBe(true);

    const directBlocked = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/content`,
      {
        method: "PUT",
        token: fullApiKey,
        body: {
          path: authPagePath,
          markdown: buildAuthPageMarkdown({
            status: "stable",
            extraNote: "Direct overwrite attempt by API key.",
          }),
        },
      },
    );
    expect(directBlocked.status).toBe(409);
    expect(asRecord(directBlocked.json?.error).code).toBe("proposal_required");

    const proposalARes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: authPagePath,
          markdown: buildAuthPageMarkdown({
            status: "stable",
            extraNote: "Proposal A: draft note with broken link.",
            includeBrokenLink: true,
          }),
          summary: "Proposal A to test lint warnings and rejection",
          claimOps: [
            {
              op: "add",
              statement: "HMAC-SHA256 signatures validate issuer and expiry.",
              evidence: [{ resource: `doc://${docSourceId}#L1-L2` }],
            },
          ],
        },
      },
    );
    expect(proposalARes.status).toBe(201);
    const proposalA = asRecord(proposalARes.json?.proposal);
    const proposalAId = String(proposalA.id);
    expect(proposalA.status).toBe("open");
    expect(String(proposalA.diffText)).toContain("+Proposal A: draft note");
    const lintWarnings = asArray(proposalA.lintWarnings).map(asRecord);
    expect(lintWarnings.some((w) => w.code === "broken_link")).toBe(true);
    const preflightSummary = asRecord(proposalA.preflightSummary);
    expect(Number(preflightSummary.totalClaims)).toBeGreaterThanOrEqual(3);
    expect(Number(preflightSummary.unresolvedCount)).toBe(0);

    const listOpenRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals?status=open`,
      { cookie: ownerCookie },
    );
    expect(listOpenRes.status).toBe(200);
    expect(
      asArray(listOpenRes.json?.items)
        .map(asRecord)
        .some((item) => item.id === proposalAId),
    ).toBe(true);

    const rejectRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals/${proposalAId}/reject`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { note: "Fix broken link before merging." },
      },
    );
    expect(rejectRes.status).toBe(200);
    const rejected = asRecord(rejectRes.json?.proposal);
    expect(rejected.status).toBe("rejected");
    expect(rejected.reviewNote).toBe("Fix broken link before merging.");

    const proposalBRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: authPagePath,
          markdown: buildAuthPageMarkdown({
            status: "stable",
            extraNote: "Approved revision note: clock skew is 60s.",
          }),
          summary: "Document 60s clock skew policy",
        },
      },
    );
    expect(proposalBRes.status).toBe(201);
    const proposalBId = String(asRecord(proposalBRes.json?.proposal).id);

    const proposalStaleRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: authPagePath,
          markdown: buildAuthPageMarkdown({
            status: "stable",
            extraNote: "Forced revision note: supersedes prior revision.",
          }),
          summary: "Concurrent proposal built against older version",
        },
      },
    );
    expect(proposalStaleRes.status).toBe(201);
    const proposalStaleId = String(
      asRecord(proposalStaleRes.json?.proposal).id,
    );

    const approveBRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals/${proposalBId}/approve`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { note: "Looks accurate." },
      },
    );
    expect(approveBRes.status).toBe(200);
    const approvedB = asRecord(approveBRes.json?.proposal);
    expect(approvedB.status).toBe("approved");
    expect(String(approvedB.appliedCommitSha ?? "").length).toBeGreaterThan(6);
    expect(String(asRecord(approveBRes.json?.page).markdown)).toContain(
      "Approved revision note: clock skew is 60s.",
    );

    const pageAfterB = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/content?path=${encodeURIComponent(authPagePath)}`,
      { cookie: ownerCookie },
    );
    expect(pageAfterB.status).toBe(200);
    expect(String(asRecord(pageAfterB.json?.page).markdown)).toContain(
      "Approved revision note: clock skew is 60s.",
    );

    const conflictApproveRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals/${proposalStaleId}/approve`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {},
      },
    );
    expect(conflictApproveRes.status).toBe(409);
    expect(asRecord(conflictApproveRes.json?.error).code).toBe(
      "version_conflict",
    );

    const forceApproveRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals/${proposalStaleId}/approve`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { force: true, note: "Force merge after manual review." },
      },
    );
    expect(forceApproveRes.status).toBe(200);
    const forceApproved = asRecord(forceApproveRes.json?.proposal);
    expect(forceApproved.status).toBe("approved");
    expect(String(forceApproved.appliedCommitSha ?? "").length).toBeGreaterThan(
      6,
    );
    expect(String(asRecord(forceApproveRes.json?.page).markdown)).toContain(
      "Forced revision note: supersedes prior revision.",
    );
  });

  test("POST /api/v1/kbs/:kbId/claims/check-diff detects line_overlap, file_deleted, and clean unrelated diffs", async () => {
    const overlapRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/claims/check-diff`,
      {
        method: "POST",
        token: kbAOnlyKey,
        body: {
          gitDiff: [
            "diff --git a/src/auth.ts b/src/auth.ts",
            "--- a/src/auth.ts",
            "+++ b/src/auth.ts",
            "@@ -15,6 +15,6 @@",
            "-  const skewSec = 30;",
            "+  const skewSec = 60;",
          ].join("\n"),
          includePrompt: true,
        },
      },
    );
    expect(overlapRes.status).toBe(200);
    expect(overlapRes.json?.hasDrift).toBe(true);
    expect(Number(overlapRes.json?.totalAffectedPages)).toBeGreaterThanOrEqual(
      1,
    );
    expect(Number(overlapRes.json?.totalAffectedClaims)).toBeGreaterThanOrEqual(
      1,
    );
    expect(String(overlapRes.json?.repairPrompt ?? "").length).toBeGreaterThan(
      50,
    );
    const affectedPages = asArray(overlapRes.json?.affectedPages).map(asRecord);
    const authAffected = affectedPages.find(
      (page) => page.path === authPagePath,
    );
    expect(authAffected).toBeDefined();
    const affectedClaims = asArray(authAffected?.affectedClaims).map(asRecord);
    expect(
      affectedClaims.some(
        (claim) =>
          claim.claimId === authClaimId && claim.reason === "line_overlap",
      ),
    ).toBe(true);

    const deletedRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/claims/check-diff`,
      {
        method: "POST",
        token: kbAOnlyKey,
        body: {
          gitDiff: [
            "diff --git a/src/legacy-session.ts b/src/legacy-session.ts",
            "deleted file mode 100644",
            "--- a/src/legacy-session.ts",
            "+++ /dev/null",
            "@@ -1,5 +0,0 @@",
            "-export function readLegacySession() {",
            "-  return null;",
            "-}",
          ].join("\n"),
        },
      },
    );
    expect(deletedRes.status).toBe(200);
    expect(deletedRes.json?.hasDrift).toBe(true);
    const deletedPages = asArray(deletedRes.json?.affectedPages).map(asRecord);
    const deletedAuthPage = deletedPages.find(
      (page) => page.path === authPagePath,
    );
    expect(deletedAuthPage).toBeDefined();
    const deletedClaims = asArray(deletedAuthPage?.affectedClaims).map(
      asRecord,
    );
    expect(
      deletedClaims.some(
        (claim) =>
          claim.claimId === legacyClaimId && claim.reason === "file_deleted",
      ),
    ).toBe(true);

    const unrelatedRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/claims/check-diff`,
      {
        method: "POST",
        token: kbAOnlyKey,
        body: {
          gitDiff: [
            "diff --git a/src/unrelated-widget.ts b/src/unrelated-widget.ts",
            "--- a/src/unrelated-widget.ts",
            "+++ b/src/unrelated-widget.ts",
            "@@ -1,2 +1,2 @@",
            "-export const label = 'old';",
            "+export const label = 'new';",
          ].join("\n"),
          includePrompt: true,
        },
      },
    );
    expect(unrelatedRes.status).toBe(200);
    expect(unrelatedRes.json?.hasDrift).toBe(false);
    expect(asArray(unrelatedRes.json?.affectedPages)).toHaveLength(0);
    expect(unrelatedRes.json?.repairPrompt).toBeUndefined();
  });

  test("CLI smoke checks: init --dry-run, verify --help, and proposal --help", async () => {
    const cliRepoDir = createTempDir("okfkb-cli-init-smoke-");
    const cliConfigDir = createTempDir("okfkb-cli-config-smoke-");
    const cliEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) cliEnv[k] = v;
    }
    cliEnv.OKFKB_CONFIG_DIR = cliConfigDir;
    cliEnv.OKFKB_API_URL = baseUrl;
    cliEnv.OKFKB_API_KEY = kbAOnlyKey;

    const runCli = async (args: string[]) => {
      const proc = Bun.spawn(["node", CLI_DIST_ENTRY, ...args], {
        cwd: cliRepoDir,
        env: cliEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    };

    const initDry = await runCli([
      "init",
      "--kb",
      kbAId,
      "--dry-run",
      "--json",
    ]);
    expect(initDry.exitCode).toBe(0);
    const initJson = JSON.parse(initDry.stdout) as Record<string, unknown>;
    expect(initJson.dryRun).toBe(true);
    expect(initJson.kbId).toBe(kbAId);

    const verifyHelp = await runCli(["verify", "--help"]);
    expect(verifyHelp.exitCode).toBe(0);
    expect(verifyHelp.stdout).toContain("okfkb verify --diff");
    expect(verifyHelp.stdout).toContain("--fail-on-drift");

    const proposalHelp = await runCli(["proposal", "--help"]);
    expect(proposalHelp.exitCode).toBe(0);
    expect(proposalHelp.stdout).toContain("okfkb proposal <subcommand>");
    expect(proposalHelp.stdout).toContain("approve");
  });
});
