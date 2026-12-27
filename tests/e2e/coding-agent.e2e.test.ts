import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
  extraHeaders: Record<string, string> = {},
): Promise<{
  status: number;
  json: Record<string, unknown> | null;
}> {
  const res = await httpRequest(baseUrl, `/mcp${queryString}`, {
    method: "POST",
    token,
    headers: { ...MCP_HEADERS, ...extraHeaders },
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

describe("Coding-Agent Capabilities E2E (Wave A + Wave B + Wave C + Wave D)", () => {
  let runtime: ServerRuntime | null = null;
  let httpServer: ReturnType<typeof Bun.serve> | null = null;
  const extraRuntimes: ServerRuntime[] = [];
  const extraServers: Array<ReturnType<typeof Bun.serve>> = [];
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
    for (const server of extraServers) {
      server.stop(true);
    }
    extraServers.length = 0;
    for (const extra of extraRuntimes) {
      await extra.close();
    }
    extraRuntimes.length = 0;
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

  test("Full MCP protocol over /mcp: 21 tools, 4 resource templates, 5 prompts, and unauthorized KB rejection", async () => {
    const toolsListRes = await mcpRpc(baseUrl, kbAOnlyKey, "tools/list");
    expect(toolsListRes.status).toBe(200);
    const toolNames = asArray(asRecord(toolsListRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(toolNames).toEqual([
      "kb_ask",
      "kb_begin",
      "kb_check_diff",
      "kb_check_duplicate",
      "kb_compile_status",
      "kb_context",
      "kb_fact_sweep",
      "kb_finish",
      "kb_ingest_source",
      "kb_inspect_page_claims",
      "kb_list_faqs",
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
      "okf_distill_session",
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
      {
        name: "okf_distill_session",
        arguments: {
          kbId: kbAId,
          topic: "Token Rotation Policy",
          findingsSummary: "Session tokens now rotate on every refresh.",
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
      const text = String(content.text ?? "");
      expect(text.length).toBeGreaterThan(40);
      if (promptCall.name === "okf_distill_session") {
        expect(text).toContain("kb_check_duplicate");
        expect(text).toContain("kb_propose_page");
      }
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

  test("Mermaid linter detects invalid_mermaid in broken proposals and passes valid flowchart TD", async () => {
    const brokenMarkdown = `---
type: 架构设计
title: Broken Mermaid Proposal
description: Page with malformed mermaid diagrams.
status: draft
---

# Broken Mermaid Proposal

## Diagram

\`\`\`mermaid
subgraph AuthCluster
  A --> B
\`\`\`

\`\`\`mermaid
notADiagramHeader
  X --> Y
\`\`\`
`;
    const brokenRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: "architecture/mermaid-broken.md",
          markdown: brokenMarkdown,
          summary: "Propose page with broken mermaid blocks",
        },
      },
    );
    expect(brokenRes.status).toBe(201);
    const brokenWarnings = asArray(
      asRecord(brokenRes.json?.proposal).lintWarnings,
    ).map(asRecord);
    const invalidMermaidWarnings = brokenWarnings.filter(
      (warning) => warning.code === "invalid_mermaid",
    );
    expect(invalidMermaidWarnings.length).toBeGreaterThanOrEqual(2);

    const validMarkdown = `---
type: 架构设计
title: Valid Mermaid Proposal
description: Page with a valid flowchart TD diagram.
status: draft
---

# Valid Mermaid Proposal

## Diagram

\`\`\`mermaid
flowchart TD
  subgraph AuthFlow["Auth Flow"]
    Client[Client] --> Gateway[API Gateway]
    Gateway --> Validator[Token Validator]
  end
\`\`\`
`;
    const validRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: "architecture/mermaid-valid.md",
          markdown: validMarkdown,
          summary: "Propose page with valid flowchart TD",
        },
      },
    );
    expect(validRes.status).toBe(201);
    const validWarnings = asArray(
      asRecord(validRes.json?.proposal).lintWarnings,
    ).map(asRecord);
    expect(
      validWarnings.filter((warning) => warning.code === "invalid_mermaid"),
    ).toHaveLength(0);
  });

  test("MCP toolset profiles (?profile=agent, ?profile=read, ?profile=full, and X-OKF-MCP-Profile header)", async () => {
    const expectedTemplates = [
      "okf://kbs/{kbId}/claims/{+path}",
      "okf://kbs/{kbId}/graph",
      "okf://kbs/{kbId}/index",
      "okf://kbs/{kbId}/pages/{+path}",
    ];
    const expectedPrompts = [
      "kb-debug-trace",
      "kb-orient-task",
      "kb-review-diff",
      "kb-update-docs",
      "okf_distill_session",
    ];

    const agentToolsRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "tools/list",
      undefined,
      "?profile=agent",
    );
    expect(agentToolsRes.status).toBe(200);
    const agentToolNames = asArray(asRecord(agentToolsRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(agentToolNames).toEqual([
      "kb_check_diff",
      "kb_check_duplicate",
      "kb_context",
      "kb_propose_page",
      "kb_read_batch",
      "kb_search",
    ]);

    const agentTemplatesRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "resources/templates/list",
      undefined,
      "?profile=agent",
    );
    expect(agentTemplatesRes.status).toBe(200);
    expect(
      asArray(asRecord(agentTemplatesRes.json?.result).resourceTemplates)
        .map((entry) => String(asRecord(entry).uriTemplate))
        .sort(),
    ).toEqual(expectedTemplates);

    const agentPromptsRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "prompts/list",
      undefined,
      "?profile=agent",
    );
    expect(agentPromptsRes.status).toBe(200);
    expect(
      asArray(asRecord(agentPromptsRes.json?.result).prompts)
        .map((entry) => String(asRecord(entry).name))
        .sort(),
    ).toEqual(expectedPrompts);

    const readToolsRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "tools/list",
      undefined,
      "?profile=read",
    );
    expect(readToolsRes.status).toBe(200);
    const readToolNames = asArray(asRecord(readToolsRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(readToolNames).toEqual([
      "kb_context",
      "kb_read",
      "kb_read_batch",
      "kb_search",
    ]);

    const readTemplatesRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "resources/templates/list",
      undefined,
      "?profile=read",
    );
    expect(readTemplatesRes.status).toBe(200);
    expect(
      asArray(asRecord(readTemplatesRes.json?.result).resourceTemplates)
        .map((entry) => String(asRecord(entry).uriTemplate))
        .sort(),
    ).toEqual(expectedTemplates);

    const readPromptsRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "prompts/list",
      undefined,
      "?profile=read",
    );
    expect(readPromptsRes.status).toBe(200);
    expect(
      asArray(asRecord(readPromptsRes.json?.result).prompts)
        .map((entry) => String(asRecord(entry).name))
        .sort(),
    ).toEqual(expectedPrompts);

    const fullToolsRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "tools/list",
      undefined,
      "?profile=full",
    );
    expect(fullToolsRes.status).toBe(200);
    const fullToolNames = asArray(asRecord(fullToolsRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(fullToolNames).toHaveLength(21);
    expect(fullToolNames).toContain("kb_list_faqs");

    const headerAgentRes = await mcpRpc(
      baseUrl,
      kbAOnlyKey,
      "tools/list",
      undefined,
      "",
      { "X-OKF-MCP-Profile": "agent" },
    );
    expect(headerAgentRes.status).toBe(200);
    const headerToolNames = asArray(asRecord(headerAgentRes.json?.result).tools)
      .map((entry) => String(asRecord(entry).name))
      .sort();
    expect(headerToolNames).toEqual([
      "kb_check_diff",
      "kb_check_duplicate",
      "kb_context",
      "kb_propose_page",
      "kb_read_batch",
      "kb_search",
    ]);
  });

  test("Optional hybrid semantic retrieval (local-hash enabled vs disabled BM25 fallback)", async () => {
    const defaultReady = await httpRequest(baseUrl, "/health/ready");
    expect(defaultReady.status).toBe(200);
    expect(asRecord(defaultReady.json?.capabilities).hybridSearch).toBe(false);

    const fallbackSearch = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: kbAOnlyKey,
      body: {
        kbId: kbAId,
        query: "HMAC-SHA256",
        mode: "hybrid",
      },
    });
    expect(fallbackSearch.status).toBe(200);
    expect(fallbackSearch.json?.hybridUsed).toBe(false);
    expect(asArray(fallbackSearch.json?.results).length).toBeGreaterThanOrEqual(
      1,
    );

    const hybridDataDir = createTempDir("okfkb-hybrid-e2e-");
    const hybridConfig = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "all",
      WORKER_POLL_MS: "100",
      DATA_DIR: hybridDataDir,
      API_KEY_SECRET: PROD_SECRET,
      TRUST_PROXY: "true",
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
      EMBEDDING_PROVIDER: "local-hash",
    });
    const hybridRuntime = await createServerRuntime(hybridConfig);
    extraRuntimes.push(hybridRuntime);
    const hybridServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: hybridRuntime.app.fetch,
    });
    extraServers.push(hybridServer);
    const hybridBaseUrl = `http://127.0.0.1:${hybridServer.port}`;

    const hybridReady = await httpRequest(hybridBaseUrl, "/health/ready");
    expect(hybridReady.status).toBe(200);
    expect(asRecord(hybridReady.json?.capabilities).hybridSearch).toBe(true);

    const setupRes = await httpRequest(hybridBaseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.9" },
      body: {
        email: "hybrid@coding-agent.test",
        name: "Hybrid Owner",
        password: "HybridPassword123!",
        workspaceName: "Hybrid Workspace",
      },
    });
    expect(setupRes.status).toBe(201);
    const hybridCookie = extractSessionCookie(setupRes.headers);

    const kbRes = await httpRequest(
      hybridBaseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: hybridCookie,
        origin: hybridBaseUrl,
        body: {
          name: "Hybrid Retrieval KB",
          description: "Semantic retrieval verification KB",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const hybridKbId = String(asRecord(kbRes.json?.kb).id);

    const writeCachePage = await httpRequest(
      hybridBaseUrl,
      `/api/v1/kbs/${hybridKbId}/pages/content`,
      {
        method: "PUT",
        cookie: hybridCookie,
        origin: hybridBaseUrl,
        body: {
          path: "architecture/redis-cache.md",
          markdown: `---
type: 架构设计
title: Redis Cache Layer
description: Distributed redis cache and TTL eviction policy.
status: stable
---

# Redis Cache Layer

## Eviction Policy

Redis cache entries expire using sliding TTL windows and memoized lookups to protect backend storage.
`,
          message: "Seed redis cache page",
        },
      },
    );
    expect(writeCachePage.status).toBe(200);

    const writeDeployPage = await httpRequest(
      hybridBaseUrl,
      `/api/v1/kbs/${hybridKbId}/pages/content`,
      {
        method: "PUT",
        cookie: hybridCookie,
        origin: hybridBaseUrl,
        body: {
          path: "runbooks/k8s-deploy.md",
          markdown: `---
type: 运维手册
title: Kubernetes Deployment
description: Docker and kubernetes rollout procedures.
status: stable
---

# Kubernetes Deployment

## Rollout Checklist

Deploy docker containers to kubernetes clusters using staged blue-green rollouts.
`,
          message: "Seed deployment page",
        },
      },
    );
    expect(writeDeployPage.status).toBe(200);

    const embeddings = await hybridRuntime.db.listKbEmbeddings({
      kbIds: [hybridKbId],
      model: hybridRuntime.embeddingService.getModelId(),
      targetKind: "section",
    });
    expect(embeddings.length).toBeGreaterThanOrEqual(2);
    expect(
      embeddings.some((row) => row.pagePath === "architecture/redis-cache.md"),
    ).toBe(true);

    const hybridSearchRes = await httpRequest(hybridBaseUrl, "/api/v1/search", {
      method: "POST",
      cookie: hybridCookie,
      origin: hybridBaseUrl,
      body: {
        kbId: hybridKbId,
        query: "缓存",
        mode: "hybrid",
      },
    });
    expect(hybridSearchRes.status).toBe(200);
    expect(hybridSearchRes.json?.hybridUsed).toBe(true);
    const hybridHits = asArray(hybridSearchRes.json?.results).map(asRecord);
    expect(hybridHits.length).toBeGreaterThanOrEqual(1);
    expect(hybridHits[0]?.page).toBe("architecture/redis-cache.md");
  }, 30_000);

  test("Hybrid retrieval closure: uncompiled source_chunks recall & cleanup, Q&A auto-hybrid, and /reindex RBAC backfill", async () => {
    const closureDataDir = createTempDir("okfkb-hybrid-closure-e2e-");
    const closureConfig = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: closureDataDir,
      API_KEY_SECRET: PROD_SECRET,
      TRUST_PROXY: "true",
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
      EMBEDDING_PROVIDER: "local-hash",
    });
    const closureRuntime = await createServerRuntime(closureConfig);
    extraRuntimes.push(closureRuntime);
    const closureServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: closureRuntime.app.fetch,
    });
    extraServers.push(closureServer);
    const closureBaseUrl = `http://127.0.0.1:${closureServer.port}`;
    const modelId = closureRuntime.embeddingService.getModelId();

    const setupRes = await httpRequest(closureBaseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.19" },
      body: {
        email: "closure@coding-agent.test",
        name: "Closure Owner",
        password: "ClosurePassword123!",
        workspaceName: "Closure Workspace",
      },
    });
    expect(setupRes.status).toBe(201);
    const closureCookie = extractSessionCookie(setupRes.headers);

    const kbRes = await httpRequest(
      closureBaseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          name: "Hybrid Closure KB",
          description: "End-to-end verification of hybrid retrieval closure",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const closureKbId = String(asRecord(kbRes.json?.kb).id);

    const rawSourceRes = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/sources`,
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          type: "upload",
          name: "oauth-session-notes.md",
          filename: "oauth-session-notes.md",
          mimeType: "text/markdown",
          content:
            "# OAuth Session Notes\n\nOAuth token session expiration requires refresh cookie validation and strict login authorization checks.\n",
        },
      },
    );
    expect(rawSourceRes.status).toBe(201);
    const rawSourceId = String(asRecord(rawSourceRes.json?.source).id);

    const chunkEmbeddingsBefore = await closureRuntime.db.listKbEmbeddings({
      kbIds: [closureKbId],
      model: modelId,
      targetKind: "source_chunk",
    });
    expect(chunkEmbeddingsBefore.length).toBeGreaterThanOrEqual(1);
    expect(
      chunkEmbeddingsBefore.every(
        (row) =>
          row.targetKind === "source_chunk" &&
          row.pagePath === `sources/${rawSourceId}`,
      ),
    ).toBe(true);

    const chunkOnlySearch = await httpRequest(
      closureBaseUrl,
      "/api/v1/search",
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          kbId: closureKbId,
          query: "鉴权 登录 令牌",
          mode: "hybrid",
        },
      },
    );
    expect(chunkOnlySearch.status).toBe(200);
    expect(chunkOnlySearch.json?.hybridUsed).toBe(true);
    const chunkOnlyHits = asArray(chunkOnlySearch.json?.results).map(asRecord);
    expect(chunkOnlyHits.length).toBeGreaterThanOrEqual(1);
    const recalledChunk = chunkOnlyHits.find(
      (hit) => hit.kind === "source_chunk" && hit.sourceId === rawSourceId,
    );
    expect(recalledChunk).toBeDefined();

    const writeOauthPage = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/pages/content`,
      {
        method: "PUT",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          path: "architecture/oauth-session.md",
          markdown: `---
type: 架构设计
title: OAuth Authentication & Session Policy
description: OAuth login, token issuance, and session expiration rules.
status: stable
---

# OAuth Authentication & Session Policy

## Token Expiration

OAuth authorization validates every login token and enforces sliding session expiration windows.
`,
          message: "Seed OAuth architecture page",
        },
      },
    );
    expect(writeOauthPage.status).toBe(200);

    const rankedSearch = await httpRequest(closureBaseUrl, "/api/v1/search", {
      method: "POST",
      cookie: closureCookie,
      origin: closureBaseUrl,
      body: {
        kbId: closureKbId,
        query: "鉴权 登录 令牌",
        mode: "hybrid",
      },
    });
    expect(rankedSearch.status).toBe(200);
    expect(rankedSearch.json?.hybridUsed).toBe(true);
    const rankedHits = asArray(rankedSearch.json?.results).map(asRecord);
    const okfIdx = rankedHits.findIndex(
      (hit) =>
        hit.kind === "section" && hit.page === "architecture/oauth-session.md",
    );
    const rawChunkIdx = rankedHits.findIndex(
      (hit) => hit.kind === "source_chunk" && hit.sourceId === rawSourceId,
    );
    expect(okfIdx).toBe(0);
    expect(rawChunkIdx).toBeGreaterThan(okfIdx);
    expect(Number(rankedHits[okfIdx]?.score)).toBeGreaterThan(
      Number(rankedHits[rawChunkIdx]?.score),
    );

    const deleteSourceRes = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/sources/${rawSourceId}`,
      {
        method: "DELETE",
        cookie: closureCookie,
        origin: closureBaseUrl,
      },
    );
    expect(deleteSourceRes.status).toBe(200);

    const chunkEmbeddingsAfterDelete = await closureRuntime.db.listKbEmbeddings(
      {
        kbIds: [closureKbId],
        model: modelId,
        targetKind: "source_chunk",
      },
    );
    expect(
      chunkEmbeddingsAfterDelete.filter(
        (row) => row.pagePath === `sources/${rawSourceId}`,
      ),
    ).toHaveLength(0);

    const writeCachePage = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/pages/content`,
      {
        method: "PUT",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          path: "architecture/redis-cache.md",
          markdown: `---
type: 架构设计
title: Redis Cache Layer
description: Distributed redis cache and TTL eviction policy.
status: stable
---

# Redis Cache Layer

## Eviction Policy

Redis cache entries expire using sliding TTL windows and memoized lookups to protect backend storage.
`,
          message: "Seed redis cache page",
        },
      },
    );
    expect(writeCachePage.status).toBe(200);

    const askRes = await httpRequest(closureBaseUrl, "/api/v1/ask", {
      method: "POST",
      cookie: closureCookie,
      origin: closureBaseUrl,
      body: {
        kbId: closureKbId,
        question: "缓存过期策略怎么设计？",
        stream: false,
      },
    });
    expect(askRes.status).toBe(200);
    expect(askRes.json?.mode).toBe("extractive-fallback");
    const askCitations = asArray(askRes.json?.citations).map(asRecord);
    expect(
      askCitations.some(
        (citation) => citation.page === "architecture/redis-cache.md",
      ),
    ).toBe(true);

    const extraSourceRes = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/sources`,
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          type: "upload",
          name: "db-migration-notes.md",
          filename: "db-migration-notes.md",
          mimeType: "text/markdown",
          content:
            "# Database Migration Notes\n\nPostgreSQL schema migrations run inside transactions before rollout.\n",
        },
      },
    );
    expect(extraSourceRes.status).toBe(201);
    const extraSourceId = String(asRecord(extraSourceRes.json?.source).id);

    const viewerKeyRes = await httpRequest(
      closureBaseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          name: "Viewer Reindex Test Key",
          role: "viewer",
          scopes: ["kb:read"],
        },
      },
    );
    expect(viewerKeyRes.status).toBe(201);
    const viewerKey = String(viewerKeyRes.json?.secretKey);

    const editorKeyRes = await httpRequest(
      closureBaseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: closureCookie,
        origin: closureBaseUrl,
        body: {
          name: "Editor Reindex Test Key",
          role: "editor",
          scopes: ["kb:read", "kb:write"],
        },
      },
    );
    expect(editorKeyRes.status).toBe(201);
    const editorKey = String(editorKeyRes.json?.secretKey);

    const viewerReindexRes = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/reindex`,
      {
        method: "POST",
        token: viewerKey,
      },
    );
    expect(viewerReindexRes.status).toBe(403);

    await closureRuntime.db.deleteKbEmbeddingsByPage(
      closureKbId,
      "architecture/oauth-session.md",
    );
    await closureRuntime.db.deleteKbEmbeddingsByPage(
      closureKbId,
      "architecture/redis-cache.md",
    );
    await closureRuntime.db.deleteKbEmbeddingsBySource(
      closureKbId,
      extraSourceId,
    );
    expect(
      await closureRuntime.db.countKbEmbeddings(closureKbId, modelId),
    ).toBe(0);

    const editorReindexRes = await httpRequest(
      closureBaseUrl,
      `/api/v1/kbs/${closureKbId}/reindex`,
      {
        method: "POST",
        token: editorKey,
      },
    );
    expect(editorReindexRes.status).toBe(200);
    expect(editorReindexRes.json?.kbId).toBe(closureKbId);
    expect(Number(editorReindexRes.json?.pageCount)).toBe(2);
    expect(Number(editorReindexRes.json?.sectionCount)).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      Number(editorReindexRes.json?.sourceChunkCount),
    ).toBeGreaterThanOrEqual(1);
    expect(
      Number(editorReindexRes.json?.embeddingCount),
    ).toBeGreaterThanOrEqual(3);
    expect(editorReindexRes.json?.hybridEnabled).toBe(true);
    expect(editorReindexRes.json?.rerankEnabled).toBe(false);
    expect(editorReindexRes.json?.embeddingModel).toBe(modelId);
    expect(
      await closureRuntime.db.countKbEmbeddings(closureKbId, modelId),
    ).toBe(Number(editorReindexRes.json?.embeddingCount));
  }, 30_000);

  test("Resumable compilation (resumeJobId) and large-repo Git ingestion (>100 files)", async () => {
    const workerDataDir = createTempDir("okfkb-worker-e2e-");
    const workerConfig = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "all",
      WORKER_POLL_MS: "100",
      DATA_DIR: workerDataDir,
      API_KEY_SECRET: PROD_SECRET,
      TRUST_PROXY: "true",
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
    });
    const workerRuntime = await createServerRuntime(workerConfig);
    extraRuntimes.push(workerRuntime);
    const workerServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: workerRuntime.app.fetch,
    });
    extraServers.push(workerServer);
    const workerBaseUrl = `http://127.0.0.1:${workerServer.port}`;

    const setupRes = await httpRequest(workerBaseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.12" },
      body: {
        email: "compiler@coding-agent.test",
        name: "Compiler Owner",
        password: "CompilerPassword123!",
        workspaceName: "Compiler Workspace",
      },
    });
    expect(setupRes.status).toBe(201);
    const workerCookie = extractSessionCookie(setupRes.headers);

    const kbRes = await httpRequest(
      workerBaseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          name: "Large Repo & Resume KB",
          description: "E2E test KB for large git ingestion and compile resume",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const workerKbId = String(asRecord(kbRes.json?.kb).id);

    const largeRepoDir = createTempDir("okfkb-large-repo-");
    mkdirSync(path.join(largeRepoDir, "src"), { recursive: true });
    writeFileSync(
      path.join(largeRepoDir, "README.md"),
      "# Large Synthetic Repo\n\nContains 120 files for explorer E2E testing.\n",
    );
    writeFileSync(
      path.join(largeRepoDir, "package.json"),
      JSON.stringify(
        { name: "large-synthetic-repo", version: "1.0.0" },
        null,
        2,
      ),
    );
    for (let i = 1; i <= 118; i += 1) {
      const padded = String(i).padStart(3, "0");
      writeFileSync(
        path.join(largeRepoDir, "src", `module-${padded}.ts`),
        `export const moduleId${padded} = "mod-${padded}";\nexport function compute${padded}(n: number): number { return n + ${i}; }\n`,
      );
    }
    for (const gitArgs of [
      ["init"],
      ["config", "user.email", "ci@coding-agent.test"],
      ["config", "user.name", "CI Bot"],
      ["add", "."],
      ["commit", "-m", "Seed 120 files"],
    ]) {
      const proc = Bun.spawnSync(["git", ...gitArgs], {
        cwd: largeRepoDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proc.exitCode).toBe(0);
    }

    const largeGitRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/sources`,
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          type: "git",
          name: "large-synthetic-repo",
          uri: largeRepoDir,
        },
      },
    );
    expect(largeGitRes.status).toBe(201);
    const largeSource = asRecord(largeGitRes.json?.source);
    const largeSourceId = String(largeSource.id);
    const largeMeta = asRecord(largeSource.metadata);
    expect(Number(largeMeta.fileCount)).toBe(120);
    expect(asArray(largeMeta.files)).toHaveLength(120);
    expect(largeMeta.repoRoot).toBe(realpathSync(largeRepoDir));
    expect(Number(largeMeta.indexedOnlyFileCount)).toBeGreaterThan(0);

    const chunksRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/sources/${largeSourceId}/chunks?pageSize=100`,
      { cookie: workerCookie },
    );
    expect(chunksRes.status).toBe(200);
    const allChunkText = asArray(chunksRes.json?.chunks)
      .map((entry) => String(asRecord(entry).content ?? ""))
      .join("\n");
    expect(allChunkText).toContain("## Repository File Index");

    const srcARes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/sources`,
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          type: "upload",
          name: "done-source.md",
          filename: "done-source.md",
          mimeType: "text/markdown",
          content: "# Done Source\n\nAlready compiled content.\n",
        },
      },
    );
    expect(srcARes.status).toBe(201);
    const srcAId = String(asRecord(srcARes.json?.source).id);

    const srcBRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/sources`,
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          type: "upload",
          name: "remaining-source.md",
          filename: "remaining-source.md",
          mimeType: "text/markdown",
          content:
            "# Remaining Source\n\n## Rate Limiter\n\nSliding window token bucket enforces per-tenant burst quotas.\n",
        },
      },
    );
    expect(srcBRes.status).toBe(201);
    const srcBId = String(asRecord(srcBRes.json?.source).id);

    const sentinelPath = "topics/checkpoint-done.md";
    const remainingPath = "topics/resumed-next.md";
    const sentinelRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/pages/content`,
      {
        method: "PUT",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          path: sentinelPath,
          markdown: `---
type: 业务概念
title: Checkpoint Done Page
description: Already compiled prior to interruption.
status: draft
---

# Checkpoint Done Page

## Sentinel

CHECKPOINT_SENTINEL_UNTOUCHED
`,
          message: "Seed checkpointed page",
        },
      },
    );
    expect(sentinelRes.status).toBe(200);

    const priorJobId = "job_prior_checkpoint_e2e";
    const nowIso = new Date().toISOString();
    await workerRuntime.db.upsertCompileJob({
      id: priorJobId,
      kbId: workerKbId,
      workspaceId: "ws-default",
      type: "compile",
      status: "failed",
      progress: 50,
      currentStep: "generating",
      message: "Interrupted mid-compile",
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await workerRuntime.db.saveCompileJobOptions(priorJobId, {
      mode: "full",
      checkpoint: {
        plan: {
          summary: "Checkpointed two-page compile plan",
          pages: [
            {
              path: sentinelPath,
              title: "Checkpoint Done Page",
              type: "concept",
              purpose: "Already completed before interruption",
              seedSourceIds: [srcAId],
            },
            {
              path: remainingPath,
              title: "Resumed Next Page",
              type: "concept",
              purpose: "Compile remaining source on resume",
              seedSourceIds: [srcBId],
            },
          ],
        },
        completedPages: [sentinelPath],
      },
    });

    const missingResumeRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/compile`,
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          mode: "full",
          resumeJobId: "job_does_not_exist",
        },
      },
    );
    expect(missingResumeRes.status).toBe(404);

    const resumeRes = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/compile`,
      {
        method: "POST",
        cookie: workerCookie,
        origin: workerBaseUrl,
        body: {
          mode: "full",
          resumeJobId: priorJobId,
        },
      },
    );
    expect(resumeRes.status).toBe(202);
    const resumedJobId = String(asRecord(resumeRes.json?.job).id);

    let finalJobStatus = "";
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const pollRes = await httpRequest(
        workerBaseUrl,
        `/api/v1/jobs/${resumedJobId}`,
        { cookie: workerCookie },
      );
      expect(pollRes.status).toBe(200);
      finalJobStatus = String(asRecord(pollRes.json?.job).status);
      if (finalJobStatus === "complete" || finalJobStatus === "failed") {
        break;
      }
      await Bun.sleep(100);
    }
    expect(finalJobStatus).toBe("complete");

    const sentinelAfter = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/pages/content?path=${encodeURIComponent(sentinelPath)}`,
      { cookie: workerCookie },
    );
    expect(sentinelAfter.status).toBe(200);
    expect(String(asRecord(sentinelAfter.json?.page).markdown)).toContain(
      "CHECKPOINT_SENTINEL_UNTOUCHED",
    );

    const remainingAfter = await httpRequest(
      workerBaseUrl,
      `/api/v1/kbs/${workerKbId}/pages/content?path=${encodeURIComponent(remainingPath)}`,
      { cookie: workerCookie },
    );
    expect(remainingAfter.status).toBe(200);
    expect(String(asRecord(remainingAfter.json?.page).markdown)).toContain(
      "Sliding window token bucket",
    );
  }, 30_000);

  test("Signed sync webhooks (GitHub HMAC-SHA256 & GitLab secret token)", async () => {
    const githubSecret = "gh-webhook-super-secret-e2e-98765";
    const ghCreateRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/sync-connections`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "GitHub Webhook Test Repo",
          type: "github",
          config: {
            owner: "acme",
            repo: "okf-docs",
            branch: "main",
            webhookSecret: githubSecret,
          },
        },
      },
    );
    expect(ghCreateRes.status).toBe(201);
    expect(ghCreateRes.text).not.toContain(githubSecret);
    const ghConn = asRecord(ghCreateRes.json?.connection);
    const ghConnId = String(ghConn.id);
    expect(asRecord(ghConn.configSummary).hasWebhookSecret).toBe(true);

    const pingPayload = JSON.stringify({
      zen: "Design for failure.",
      hook_id: 42,
    });

    const missingSigRes = await fetch(
      `${baseUrl}/api/v1/webhooks/sync/${ghConnId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Event": "ping",
        },
        body: pingPayload,
      },
    );
    expect(missingSigRes.status).toBe(401);

    const invalidSigRes = await fetch(
      `${baseUrl}/api/v1/webhooks/sync/${ghConnId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Event": "ping",
          "X-Hub-Signature-256":
            "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        },
        body: pingPayload,
      },
    );
    expect(invalidSigRes.status).toBe(401);

    const validSig = `sha256=${createHmac("sha256", githubSecret).update(pingPayload).digest("hex")}`;
    const validPingRes = await fetch(
      `${baseUrl}/api/v1/webhooks/sync/${ghConnId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Event": "ping",
          "X-Hub-Signature-256": validSig,
        },
        body: pingPayload,
      },
    );
    expect(validPingRes.status).toBe(200);
    const validPingJson = (await validPingRes.json()) as Record<
      string,
      unknown
    >;
    expect(validPingJson).toEqual({ ok: true, event: "ping" });

    const gitlabSecret = "gl-webhook-super-secret-e2e-54321";
    const glCreateRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/sync-connections`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "GitLab Webhook Test Project",
          type: "gitlab",
          config: {
            projectId: "acme/okf-docs",
            branch: "main",
            webhookSecret: gitlabSecret,
          },
        },
      },
    );
    expect(glCreateRes.status).toBe(201);
    expect(glCreateRes.text).not.toContain(gitlabSecret);
    const glConn = asRecord(glCreateRes.json?.connection);
    const glConnId = String(glConn.id);
    expect(asRecord(glConn.configSummary).hasWebhookSecret).toBe(true);

    const wrongGlTokenRes = await fetch(
      `${baseUrl}/api/v1/webhooks/sync/${glConnId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gitlab-Token": "wrong-gitlab-token",
          "X-Gitlab-Event": "Push Hook",
        },
        body: JSON.stringify({ object_kind: "push" }),
      },
    );
    expect(wrongGlTokenRes.status).toBe(401);

    const validGlIgnoredRes = await fetch(
      `${baseUrl}/api/v1/webhooks/sync/${glConnId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gitlab-Token": gitlabSecret,
          "X-Gitlab-Event": "Issue Hook",
        },
        body: JSON.stringify({ object_kind: "issue" }),
      },
    );
    expect(validGlIgnoredRes.status).toBe(200);
    const validGlIgnoredJson = (await validGlIgnoredRes.json()) as Record<
      string,
      unknown
    >;
    expect(validGlIgnoredJson).toEqual({
      ok: true,
      ignored: true,
      event: "issue hook",
    });
  });

  test("CLI offline --local search & context plus init --ci github --profile agent", async () => {
    const bundleDir = createTempDir("okfkb-local-bundle-");
    mkdirSync(path.join(bundleDir, "architecture"), { recursive: true });
    mkdirSync(path.join(bundleDir, "runbooks"), { recursive: true });
    writeFileSync(
      path.join(bundleDir, "architecture", "auth-flow.md"),
      buildAuthPageMarkdown({ status: "stable" }),
    );
    writeFileSync(
      path.join(bundleDir, "runbooks", "key-rollover.md"),
      buildRolloverRunbookMarkdown(),
    );

    const offlineConfigDir = createTempDir("okfkb-offline-config-");
    const offlineEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith("OKFKB_")) {
        offlineEnv[k] = v;
      }
    }
    offlineEnv.OKFKB_CONFIG_DIR = offlineConfigDir;

    const runOfflineCli = async (args: string[], cwd: string) => {
      const proc = Bun.spawn(["node", CLI_DIST_ENTRY, ...args], {
        cwd,
        env: offlineEnv,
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

    const localSearch = await runOfflineCli(
      ["search", "HMAC-SHA256", "--local", bundleDir, "--json"],
      bundleDir,
    );
    expect(localSearch.exitCode).toBe(0);
    const localSearchJson = JSON.parse(localSearch.stdout) as Record<
      string,
      unknown
    >;
    const localHits = asArray(localSearchJson.results).map(asRecord);
    expect(localHits.length).toBeGreaterThanOrEqual(1);
    expect(
      localHits.some((hit) => hit.page === "architecture/auth-flow.md"),
    ).toBe(true);

    const localHybridFallback = await runOfflineCli(
      [
        "search",
        "--local",
        bundleDir,
        "--mode",
        "hybrid",
        "HMAC-SHA256",
        "--json",
      ],
      bundleDir,
    );
    expect(localHybridFallback.exitCode).toBe(0);
    expect(localHybridFallback.stderr).toContain("falling back to bm25");
    const localHybridFallbackJson = JSON.parse(
      localHybridFallback.stdout,
    ) as Record<string, unknown>;
    expect(
      asArray(localHybridFallbackJson.results)
        .map(asRecord)
        .some((hit) => hit.page === "architecture/auth-flow.md"),
    ).toBe(true);

    const kbHelp = await runOfflineCli(["kb", "--help"], bundleDir);
    expect(kbHelp.exitCode).toBe(0);
    expect(kbHelp.stdout).toContain("reindex");

    const searchHelp = await runOfflineCli(["search", "--help"], bundleDir);
    expect(searchHelp.exitCode).toBe(0);
    expect(searchHelp.stdout).toContain("bm25|exact|hybrid");

    const localContext = await runOfflineCli(
      [
        "context",
        "HMAC-SHA256",
        "--files",
        "src/auth.ts",
        "--local",
        bundleDir,
        "--format",
        "json",
      ],
      bundleDir,
    );
    expect(localContext.exitCode).toBe(0);
    const localContextJson = JSON.parse(localContext.stdout) as Record<
      string,
      unknown
    >;
    expect(String(localContextJson.packedMarkdown)).toContain(
      "Authentication Flow",
    );
    const localMatched = asArray(localContextJson.matchedPages).map(asRecord);
    expect(localMatched[0]?.page).toBe("architecture/auth-flow.md");
    expect(localMatched[0]?.reason).toBe("file_match");
    const localNeighbors = asArray(localContextJson.neighborPages).map(
      asRecord,
    );
    expect(
      localNeighbors.some((entry) => entry.page === "runbooks/key-rollover.md"),
    ).toBe(true);

    const ciRepoDir = createTempDir("okfkb-cli-ci-smoke-");
    const ciConfigDir = createTempDir("okfkb-cli-ci-config-");
    const ciEnv: Record<string, string> = {
      ...offlineEnv,
      OKFKB_CONFIG_DIR: ciConfigDir,
      OKFKB_API_URL: baseUrl,
      OKFKB_API_KEY: kbAOnlyKey,
    };
    const ciProc = Bun.spawn(
      [
        "node",
        CLI_DIST_ENTRY,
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
      {
        cwd: ciRepoDir,
        env: ciEnv,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [ciExit, ciStdout] = await Promise.all([
      ciProc.exited,
      new Response(ciProc.stdout).text(),
    ]);
    expect(ciExit).toBe(0);
    const ciJson = JSON.parse(ciStdout) as Record<string, unknown>;
    expect(ciJson.dryRun).toBe(true);
    expect(ciJson.mcpProfile).toBe("agent");
    const ciEntries = asArray(ciJson.ci).map(asRecord);
    expect(
      ciEntries.some(
        (entry) =>
          entry.provider === "github" &&
          String(entry.path).endsWith(
            path.join(".github", "workflows", "okf-kb-drift.yml"),
          ),
      ),
    ).toBe(true);
    const mcpEntries = asArray(ciJson.mcp).map(asRecord);
    expect(mcpEntries.length).toBeGreaterThan(0);
    for (const entry of mcpEntries) {
      expect(entry.profile).toBe("agent");
      expect(String(entry.endpointUrl)).toContain("profile=agent");
    }
  });

  test("Wave E/F: lifecycle demotion (0.4x) and typed epistemic graph context pack", async () => {
    const kbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Epistemic Lifecycle KB",
          description: "KB for lifecycle demotion and typed epistemic graph",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const epistemicKbId = String(asRecord(kbRes.json?.kb).id);

    const pagesToSeed = [
      {
        path: "architecture/auth-v2.md",
        markdown: `---
type: 架构设计
title: Auth V2 Rotation Contract
description: Active epistemicTokenRotation architecture using Ed25519 keys.
status: stable
---

# Auth V2 Rotation Contract

## Token Rotation

The epistemicTokenRotation service rotates Ed25519 signing keys every 24 hours.
`,
      },
      {
        path: "architecture/auth-v1.md",
        markdown: `---
type: 架构设计
title: Auth V1 Legacy Rotation
description: Deprecated epistemicTokenRotation design superseded by Auth V2.
status: deprecated
superseded_by: architecture/auth-v2.md
---

# Auth V1 Legacy Rotation

## Legacy Token Rotation

The epistemicTokenRotation v1 service used static HMAC keys for epistemicTokenRotation checks.
`,
      },
      {
        path: "architecture/auth-conflict.md",
        markdown: `---
type: 架构设计
title: Auth Contradicting Notes
description: Conflicting notes about signing key expiry windows.
status: draft
contradicts:
  - architecture/auth-v2.md
---

# Auth Contradicting Notes

## Conflicting Expiry

Claims signing keys never expire in production clusters, opposing the active policy.
`,
      },
    ];

    for (const page of pagesToSeed) {
      const writeRes = await httpRequest(
        baseUrl,
        `/api/v1/kbs/${epistemicKbId}/pages/content`,
        {
          method: "PUT",
          cookie: ownerCookie,
          origin: baseUrl,
          body: {
            path: page.path,
            markdown: page.markdown,
            message: `Seed ${page.path}`,
          },
        },
      );
      expect(writeRes.status).toBe(200);
    }

    const searchRes = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: epistemicKbId,
        query: "epistemicTokenRotation",
        mode: "bm25",
      },
    });
    expect(searchRes.status).toBe(200);
    const hits = asArray(searchRes.json?.results).map(asRecord);
    const v2Idx = hits.findIndex(
      (hit) => hit.page === "architecture/auth-v2.md",
    );
    const v1Idx = hits.findIndex(
      (hit) => hit.page === "architecture/auth-v1.md",
    );
    expect(v2Idx).toBeGreaterThanOrEqual(0);
    expect(v1Idx).toBeGreaterThan(v2Idx);
    expect(Number(hits[v2Idx]?.score)).toBeGreaterThan(
      Number(hits[v1Idx]?.score),
    );
    expect(hits[v1Idx]?.status).toBe("deprecated");
    expect(String(hits[v1Idx]?.supersededBy ?? "")).toContain(
      "architecture/auth-v2",
    );

    const packRes = await httpRequest(baseUrl, "/api/v1/context/pack", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: epistemicKbId,
        query: "epistemicTokenRotation",
        includeGraphNeighbors: true,
        includeProvenance: true,
        maxTokens: 6000,
      },
    });
    expect(packRes.status).toBe(200);
    const matched = asArray(packRes.json?.matchedPages).map(asRecord);
    const neighbors = asArray(packRes.json?.neighborPages).map(asRecord);
    const warnings = asArray(packRes.json?.warnings).map(String);

    const v1Matched = matched.find(
      (entry) => entry.page === "architecture/auth-v1.md",
    );
    expect(v1Matched).toBeDefined();
    expect(v1Matched?.epistemicAlert).toBe("supersedes");
    expect(v1Matched?.relation).toBe("supersedes");

    const v2Matched = matched.find(
      (entry) => entry.page === "architecture/auth-v2.md",
    );
    expect(v2Matched).toBeDefined();
    expect(v2Matched?.epistemicAlert).toBe("supersedes");

    const conflictNeighbor = neighbors.find(
      (entry) => entry.page === "architecture/auth-conflict.md",
    );
    expect(conflictNeighbor).toBeDefined();
    expect(conflictNeighbor?.relation).toBe("contradicts");
    expect(conflictNeighbor?.epistemicAlert).toBe("contradicts");

    expect(
      warnings.some(
        (w) =>
          w.includes("[deprecated]") &&
          w.includes("architecture/auth-v1.md") &&
          w.includes("architecture/auth-v2.md"),
      ),
    ).toBe(true);
    expect(
      warnings.some(
        (w) =>
          w.includes("[contradicts]") &&
          w.includes("architecture/auth-conflict.md"),
      ),
    ).toBe(true);
  });

  test("Wave E/F: pre-write duplicate guard over REST and MCP kb_check_duplicate", async () => {
    const overlappingDraft = {
      title: "Authentication Flow",
      markdown: buildAuthPageMarkdown({ status: "draft" }),
    };

    const restDupRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/check-duplicate`,
      {
        method: "POST",
        token: kbAOnlyKey,
        body: overlappingDraft,
      },
    );
    expect(restDupRes.status).toBe(200);
    expect(restDupRes.json?.hasDuplicates).toBe(true);
    const restCandidates = asArray(restDupRes.json?.candidates).map(asRecord);
    expect(
      restCandidates.some((candidate) => candidate.path === authPagePath),
    ).toBe(true);

    const mcpDupCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_check_duplicate",
      arguments: {
        kbId: kbAId,
        ...overlappingDraft,
      },
    });
    expect(mcpDupCall.status).toBe(200);
    const mcpDupPayload = parseToolPayload(mcpDupCall.json);
    expect(mcpDupPayload.hasDuplicates).toBe(true);
    expect(
      asArray(mcpDupPayload.candidates)
        .map(asRecord)
        .some((candidate) => candidate.path === authPagePath),
    ).toBe(true);

    const unrelatedDraft = {
      title: "Quantum Telemetry Cooling",
      markdown: `---
type: 业务概念
title: Quantum Telemetry Cooling
description: Cryogenic helium loop calibration for optical sensors.
status: draft
---

# Quantum Telemetry Cooling

## Cryostat Calibration

Helium pressure sensors stabilize superconducting coils at 4.2 Kelvin.
`,
    };

    const restUniqueRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/check-duplicate`,
      {
        method: "POST",
        token: kbAOnlyKey,
        body: unrelatedDraft,
      },
    );
    expect(restUniqueRes.status).toBe(200);
    expect(restUniqueRes.json?.hasDuplicates).toBe(false);
    expect(asArray(restUniqueRes.json?.candidates)).toHaveLength(0);

    const mcpUniqueCall = await mcpRpc(baseUrl, kbAOnlyKey, "tools/call", {
      name: "kb_check_duplicate",
      arguments: {
        kbId: kbAId,
        ...unrelatedDraft,
      },
    });
    expect(mcpUniqueCall.status).toBe(200);
    const mcpUniquePayload = parseToolPayload(mcpUniqueCall.json);
    expect(mcpUniquePayload.hasDuplicates).toBe(false);
    expect(asArray(mcpUniquePayload.candidates)).toHaveLength(0);
  });

  test("Wave E/F: strict OKF linter (/lint) and DLP proposal gate (blockOnDlp true vs false)", async () => {
    const kbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Strict Lint & DLP KB",
          description: "KB for strict OKF linter and DLP proposal gate",
          mode: "docs",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const lintKbId = String(asRecord(kbRes.json?.kb).id);

    const leakedToken = "ghp_0123456789abcdefghij0123456789abcd";
    const noisyMarkdown = `---
type: 架构设计
title: Strict Lint Target
description: Page exercising DLP, stale verification, table escaped pipe, and wanted pages.
status: draft
generated:
  by: okf-kb/compiler
  at: "2026-06-15T12:00:00Z"
verified:
  - by: reviewer@okf.test
    at: "2026-06-01T08:00:00Z"
---

# Strict Lint Target

## Hygiene Violations

Local file path: /Users/alice/secret/config.env
Token sample: ${leakedToken}
See missing spec: [Wanted Spec](../specs/wanted-target.md)

| Column | Reference |
| --- | --- |
| Auth | [[Auth Spec\\|Alias]] |
`;

    const writeRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${lintKbId}/pages/content`,
      {
        method: "PUT",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: "architecture/lint-target.md",
          markdown: noisyMarkdown,
          message: "Seed lint target page",
        },
      },
    );
    expect(writeRes.status).toBe(200);

    const lintRes = await httpRequest(baseUrl, `/api/v1/kbs/${lintKbId}/lint`, {
      token: fullApiKey,
    });
    expect(lintRes.status).toBe(200);
    const warnings = asArray(lintRes.json?.warnings).map(asRecord);
    const warningCodes = new Set(warnings.map((w) => String(w.code)));
    expect(warningCodes.has("dlp_leak")).toBe(true);
    expect(warningCodes.has("stale_verification")).toBe(true);
    expect(warningCodes.has("table_escaped_pipe")).toBe(true);
    const wantedPages = asArray(lintRes.json?.wantedPages).map(asRecord);
    expect(
      wantedPages.some((entry) => entry.target === "specs/wanted-target.md"),
    ).toBe(true);

    const dlpProposalMarkdown = `---
type: 运维手册
title: Secret Leak Draft
description: Proposal containing local path and token.
status: draft
---

# Secret Leak Draft

## Credentials

Inspect /Users/alice/secret and token ${leakedToken}.
`;

    const blockedProposalRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${lintKbId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: "runbooks/secret-draft.md",
          markdown: dlpProposalMarkdown,
          summary: "Should be blocked by DLP guard",
          blockOnDlp: true,
        },
      },
    );
    expect(blockedProposalRes.status).toBe(422);
    const blockedError = asRecord(blockedProposalRes.json?.error);
    expect(String(blockedError.message)).toContain("dlp_violation");
    expect(asRecord(blockedError.details).reason).toBe("dlp_violation");

    const allowedProposalRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${lintKbId}/proposals`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: "runbooks/secret-draft.md",
          markdown: dlpProposalMarkdown,
          summary: "Allowed when blockOnDlp is false",
          blockOnDlp: false,
        },
      },
    );
    expect(allowedProposalRes.status).toBe(201);
    const allowedProposal = asRecord(allowedProposalRes.json?.proposal);
    const proposalWarnings = asArray(allowedProposal.lintWarnings).map(
      asRecord,
    );
    expect(proposalWarnings.some((w) => w.code === "dlp_leak")).toBe(true);
  });

  test("Wave E/F: tri-state fact sweep (REST & MCP dry-run + applyAsProposals)", async () => {
    const kbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Tri-State Fact Sweep KB",
          description:
            "KB verifying authoritative, restatement, and historical sweep",
          mode: "docs",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const sweepKbId = String(asRecord(kbRes.json?.kb).id);

    const staleClaim = "Session timeout is 15 minutes";
    const newFact = "Session timeout is 45 minutes";
    const authoritativePath = "architecture/session-policy.md";
    const restatementPath = "runbooks/session-ops.md";
    const historicalPath = "archive/2025-old.md";

    const sweepPages = [
      {
        path: authoritativePath,
        markdown: `---
type: 架构设计
title: Session Policy
description: Authoritative session lifetime specification.
status: stable
---

# Session Policy

## Timeout Rule

${staleClaim} across all authenticated API sessions.
`,
      },
      {
        path: restatementPath,
        markdown: `---
type: 运维手册
title: Session Operations Runbook
description: Living operations guide referencing session timeouts.
status: draft
---

# Session Operations Runbook

## Triage Checks

Remember that ${staleClaim} when diagnosing unexpected logouts.
`,
      },
      {
        path: historicalPath,
        markdown: `---
type: 历史归档
title: 2025 Legacy Session Incident
description: Historical incident record that must never be edited.
status: deprecated
---

# 2025 Legacy Session Incident

## Postmortem

At the time of the incident, ${staleClaim}.
`,
      },
    ];

    for (const page of sweepPages) {
      const res = await httpRequest(
        baseUrl,
        `/api/v1/kbs/${sweepKbId}/pages/content`,
        {
          method: "PUT",
          cookie: ownerCookie,
          origin: baseUrl,
          body: {
            path: page.path,
            markdown: page.markdown,
            message: `Seed ${page.path}`,
          },
        },
      );
      expect(res.status).toBe(200);
    }

    const dryRunRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${sweepKbId}/facts/sweep`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          targetPath: authoritativePath,
          staleClaim,
          newFact,
          applyAsProposals: false,
        },
      },
    );
    expect(dryRunRes.status).toBe(200);
    expect(dryRunRes.json?.applied).toBe(false);
    expect(asRecord(dryRunRes.json?.authoritative).path).toBe(
      authoritativePath,
    );
    const dryRestatements = asArray(dryRunRes.json?.restatements).map(asRecord);
    expect(dryRestatements.map((item) => item.path)).toEqual([restatementPath]);
    const dryHistorical = asArray(dryRunRes.json?.historicalPreserved).map(
      asRecord,
    );
    expect(dryHistorical.map((item) => item.path)).toEqual([historicalPath]);
    expect(asArray(dryRunRes.json?.createdProposals)).toHaveLength(0);

    const mcpDryRun = await mcpRpc(baseUrl, fullApiKey, "tools/call", {
      name: "kb_fact_sweep",
      arguments: {
        kbId: sweepKbId,
        targetPath: authoritativePath,
        staleClaim,
        newFact,
        applyAsProposals: false,
      },
    });
    expect(mcpDryRun.status).toBe(200);
    const mcpDryPayload = parseToolPayload(mcpDryRun.json);
    expect(mcpDryPayload.applied).toBe(false);
    expect(asRecord(mcpDryPayload.authoritative).path).toBe(authoritativePath);
    expect(asArray(mcpDryPayload.restatements)).toHaveLength(1);
    expect(asArray(mcpDryPayload.historicalPreserved)).toHaveLength(1);
    expect(asArray(mcpDryPayload.createdProposals)).toHaveLength(0);

    const proposalsBefore = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${sweepKbId}/proposals`,
      { token: fullApiKey },
    );
    expect(proposalsBefore.status).toBe(200);
    expect(asArray(proposalsBefore.json?.items)).toHaveLength(0);

    const applyRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${sweepKbId}/facts/sweep`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          targetPath: authoritativePath,
          staleClaim,
          newFact,
          applyAsProposals: true,
        },
      },
    );
    expect(applyRes.status).toBe(201);
    expect(applyRes.json?.applied).toBe(true);
    const createdProposals = asArray(applyRes.json?.createdProposals).map(
      asRecord,
    );
    expect(createdProposals).toHaveLength(2);
    const authProposal = createdProposals.find(
      (p) => p.classification === "authoritative",
    );
    const restatementProposal = createdProposals.find(
      (p) => p.classification === "restatement",
    );
    expect(authProposal?.path).toBe(authoritativePath);
    expect(String(authProposal?.diffText)).toContain(newFact);
    expect(restatementProposal?.path).toBe(restatementPath);
    expect(String(restatementProposal?.diffText)).toContain(
      "../architecture/session-policy.md",
    );
    expect(createdProposals.some((p) => p.path === historicalPath)).toBe(false);
    const appliedHistorical = asArray(applyRes.json?.historicalPreserved).map(
      asRecord,
    );
    expect(appliedHistorical.map((item) => item.path)).toEqual([
      historicalPath,
    ]);

    const historicalAfter = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${sweepKbId}/pages/content?path=${encodeURIComponent(historicalPath)}`,
      { token: fullApiKey },
    );
    expect(historicalAfter.status).toBe(200);
    expect(String(asRecord(historicalAfter.json?.page).markdown)).toContain(
      staleClaim,
    );
  });

  test("Wave E/F + Shift-Left CLI smoke checks: init --hook pre-push --dry-run --json, fact-sweep --help, kb --help", async () => {
    const cliRepoDir = createTempDir("okfkb-cli-wave-ef-");
    const cliConfigDir = createTempDir("okfkb-cli-wave-ef-cfg-");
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

    const initHookRes = await runCli([
      "init",
      "--kb",
      kbAId,
      "--hook",
      "pre-push",
      "--dry-run",
      "--json",
    ]);
    expect(initHookRes.exitCode).toBe(0);
    const initHookJson = JSON.parse(initHookRes.stdout) as Record<
      string,
      unknown
    >;
    expect(initHookJson.dryRun).toBe(true);
    const hooks = asArray(initHookJson.hooks).map(asRecord);
    expect(hooks.some((h) => h.hook === "pre-push")).toBe(true);

    const factSweepHelp = await runCli(["fact-sweep", "--help"]);
    expect(factSweepHelp.exitCode).toBe(0);
    expect(factSweepHelp.stdout).toContain("okfkb fact-sweep");
    expect(factSweepHelp.stdout).toContain("--propose");

    const kbHelp = await runCli(["kb", "--help"]);
    expect(kbHelp.exitCode).toBe(0);
    expect(kbHelp.stdout).toContain("lint");

    const faqHelp = await runCli(["faq", "--help"]);
    expect(faqHelp.exitCode).toBe(0);
    expect(faqHelp.stdout).toContain("okfkb faq");
    expect(faqHelp.stdout).toContain("list");
    expect(faqHelp.stdout).toContain("add");
    expect(faqHelp.stdout).toContain("delete");

    const workspaceHelp = await runCli(["workspace", "--help"]);
    expect(workspaceHelp.exitCode).toBe(0);
    expect(workspaceHelp.stdout).toContain("usage");
  });

  test("Wave G: Prometheus /metrics text exposition and optional token protection", async () => {
    const searchRes = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: fullApiKey,
      body: { kbId: kbAId, query: "authentication", mode: "bm25" },
    });
    expect(searchRes.status).toBe(200);

    const openMetrics = await httpRequest(baseUrl, "/metrics");
    expect(openMetrics.status).toBe(200);
    expect(openMetrics.headers.get("content-type")).toContain(
      "text/plain; version=0.0.4",
    );
    expect(openMetrics.text).toContain("okf_http_requests_total");
    expect(openMetrics.text).toContain("okf_search_requests_total");

    const metricsToken = "prom-secret-token-wave-g-001";
    const metricsDataDir = createTempDir("okfkb-metrics-token-");
    const metricsConfig = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "false",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: metricsDataDir,
      API_KEY_SECRET: PROD_SECRET,
      METRICS_ENABLED: "true",
      METRICS_TOKEN: metricsToken,
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
    });
    const metricsRuntime = await createServerRuntime(metricsConfig);
    extraRuntimes.push(metricsRuntime);
    const metricsServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: metricsRuntime.app.fetch,
    });
    extraServers.push(metricsServer);
    const metricsBaseUrl = `http://127.0.0.1:${metricsServer.port}`;

    const unauthRes = await httpRequest(metricsBaseUrl, "/metrics");
    expect(unauthRes.status).toBe(401);

    const wrongTokenRes = await httpRequest(metricsBaseUrl, "/metrics", {
      token: "wrong-token",
    });
    expect(wrongTokenRes.status).toBe(401);

    const bearerRes = await httpRequest(metricsBaseUrl, "/metrics", {
      token: metricsToken,
    });
    expect(bearerRes.status).toBe(200);
    expect(bearerRes.headers.get("content-type")).toContain(
      "text/plain; version=0.0.4",
    );
    expect(bearerRes.text).toContain("okf_http_requests_total");

    const headerRes = await httpRequest(metricsBaseUrl, "/metrics", {
      headers: { "X-Metrics-Token": metricsToken },
    });
    expect(headerRes.status).toBe(200);
    expect(headerRes.text).toContain("okf_http_requests_total");
  });

  test("Wave G: stale running compile job recovery transitions abandoned job to failed", async () => {
    expect(runtime).not.toBeNull();
    const db = runtime!.db;
    const staleJobId = "job_stale_recovery_e2e";
    const staleTs = new Date(Date.now() - 3_600_000).toISOString();
    const recoveryReason =
      "Recovered stale running compile job after worker interruption";

    await db.upsertCompileJob({
      id: staleJobId,
      kbId: kbAId,
      workspaceId: "ws-default",
      type: "compile",
      status: "running",
      progress: 42,
      currentStep: "generating",
      message: "In progress before simulated worker crash",
      startedAt: staleTs,
      createdAt: staleTs,
      updatedAt: staleTs,
    });

    const recoveredCount = await db.recoverStaleRunningJobs(
      new Date(Date.now() - 60_000).toISOString(),
      recoveryReason,
    );
    expect(recoveredCount).toBe(1);

    const recoveredJob = await db.getCompileJob(staleJobId);
    expect(recoveredJob).not.toBeNull();
    expect(recoveredJob?.status).toBe("failed");
    expect(recoveredJob?.error).toBe(recoveryReason);
    expect(typeof recoveredJob?.finishedAt).toBe("string");
  });

  test("Wave G: usage metering, workspace monthly token quota (429), and KB max pages limit (422)", async () => {
    const askRes = await httpRequest(baseUrl, "/api/v1/ask", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: kbAId,
        question: "How does token validation work?",
        mode: "fallback",
        stream: false,
      },
    });
    expect(askRes.status).toBe(200);

    const usageRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/usage?days=30",
      { token: fullApiKey },
    );
    expect(usageRes.status).toBe(200);
    expect(usageRes.json?.workspaceId).toBe("ws-default");
    expect(Number(usageRes.json?.totalEvents)).toBeGreaterThanOrEqual(1);
    expect(Number(usageRes.json?.totalTokens)).toBeGreaterThan(0);
    const byKind = asArray(usageRes.json?.byKind).map(asRecord);
    const qaKind = byKind.find((entry) => entry.kind === "qa");
    expect(qaKind).toBeDefined();
    expect(Number(qaKind?.count)).toBeGreaterThanOrEqual(1);

    const quotaDevKey = "okf_wave_g_quota_dev_key";
    const quotaDataDir = createTempDir("okfkb-quota-limits-");
    const quotaConfig = loadConfig({
      NODE_ENV: "development",
      AUTH_REQUIRED: "false",
      DEV_API_KEY: quotaDevKey,
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: quotaDataDir,
      API_KEY_SECRET: PROD_SECRET,
      WORKSPACE_MONTHLY_TOKEN_QUOTA: "10",
      KB_MAX_PAGES: "1",
      LOG_LEVEL: "error",
      RATE_LIMIT_RPM: "10000",
      ANTHROPIC_API_KEY: "",
      DOCREADER_URL: "",
      REDIS_URL: "",
    });
    const quotaRuntime = await createServerRuntime(quotaConfig);
    extraRuntimes.push(quotaRuntime);
    const quotaServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: quotaRuntime.app.fetch,
    });
    extraServers.push(quotaServer);
    const quotaBaseUrl = `http://127.0.0.1:${quotaServer.port}`;

    const createKbRes = await httpRequest(
      quotaBaseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        token: quotaDevKey,
        body: {
          name: "Quota & Page Limit KB",
          description: "Testing 422 max pages and 429 monthly token quota",
          mode: "docs",
          language: "en",
        },
      },
    );
    expect(createKbRes.status).toBe(201);
    const quotaKbId = String(asRecord(createKbRes.json?.kb).id);

    const firstPageRes = await httpRequest(
      quotaBaseUrl,
      `/api/v1/kbs/${quotaKbId}/pages/content`,
      {
        method: "PUT",
        token: quotaDevKey,
        body: {
          path: "architecture/page-one.md",
          markdown: buildAuthPageMarkdown({ status: "draft" }),
          message: "Create initial page within limit",
        },
      },
    );
    expect(firstPageRes.status).toBe(200);

    const updateExistingPageRes = await httpRequest(
      quotaBaseUrl,
      `/api/v1/kbs/${quotaKbId}/pages/content`,
      {
        method: "PUT",
        token: quotaDevKey,
        body: {
          path: "architecture/page-one.md",
          markdown: buildAuthPageMarkdown({
            status: "draft",
            extraNote: "Updated existing page remains permitted at kbMaxPages.",
          }),
          message: "Update existing page at limit",
        },
      },
    );
    expect(updateExistingPageRes.status).toBe(200);

    const secondPageRes = await httpRequest(
      quotaBaseUrl,
      `/api/v1/kbs/${quotaKbId}/pages/content`,
      {
        method: "PUT",
        token: quotaDevKey,
        body: {
          path: "architecture/page-two.md",
          markdown: buildRolloverRunbookMarkdown(),
          message: "Should exceed kbMaxPages",
        },
      },
    );
    expect(secondPageRes.status).toBe(422);
    expect(String(asRecord(secondPageRes.json?.error).message)).toContain(
      "page limit",
    );

    const firstQuotaAsk = await httpRequest(quotaBaseUrl, "/api/v1/ask", {
      method: "POST",
      token: quotaDevKey,
      body: {
        kbId: quotaKbId,
        question: "Explain HMAC-SHA256 validation and session lifecycle.",
        mode: "fallback",
        stream: false,
      },
    });
    expect(firstQuotaAsk.status).toBe(200);

    const quotaUsage = await httpRequest(
      quotaBaseUrl,
      "/api/v1/workspaces/ws-default/usage",
      { token: quotaDevKey },
    );
    expect(quotaUsage.status).toBe(200);
    expect(quotaUsage.json?.monthlyQuotaTokens).toBe(10);
    expect(quotaUsage.json?.quotaExceeded).toBe(true);

    const secondQuotaAsk = await httpRequest(quotaBaseUrl, "/api/v1/ask", {
      method: "POST",
      token: quotaDevKey,
      body: {
        kbId: quotaKbId,
        question: "Second question should be throttled by workspace quota.",
        mode: "fallback",
        stream: false,
      },
    });
    expect(secondQuotaAsk.status).toBe(429);

    const blockedCompile = await httpRequest(
      quotaBaseUrl,
      `/api/v1/kbs/${quotaKbId}/compile`,
      {
        method: "POST",
        token: quotaDevKey,
        body: { mode: "full" },
      },
    );
    expect(blockedCompile.status).toBe(429);
  });

  test("Wave H: FAQ CRUD, MCP kb_list_faqs, search boost + hitCount, faq/<id> read, and feedback-to-FAQ resolution", async () => {
    const kbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "FAQ & Feedback KB",
          description:
            "KB verifying WeKnora-style FAQ layer and feedback conversion",
          mode: "docs",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const faqKbId = String(asRecord(kbRes.json?.kb).id);

    const ssoPagePath = "architecture/sso-guide.md";
    const seedRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/pages/content`,
      {
        method: "PUT",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: ssoPagePath,
          markdown: `---
type: 架构设计
title: Enterprise SSO Guide
description: OIDC and SAML single sign-on integration details.
status: stable
---

# Enterprise SSO Guide

## Callback Configuration

Configure the SSO callback endpoint and timeout parameters in the workspace console.
`,
          message: "Seed SSO guide",
        },
      },
    );
    expect(seedRes.status).toBe(200);

    const createFaqRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/faqs`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          question: "如何配置企业 SSO 回调地址？",
          similarQuestions: [
            "SSO callback URL 在哪里设置",
            "OIDC redirect URI 配置位置",
          ],
          answer:
            "在工作区设置的单点登录页面填写 https://kb.example.com/auth/callback 并保存生效。",
          sourcePage: ssoPagePath,
          tags: ["sso", "oidc"],
        },
      },
    );
    expect(createFaqRes.status).toBe(201);
    const createdFaq = asRecord(createFaqRes.json?.faq);
    const faqId = String(createdFaq.id);
    expect(faqId.startsWith("faq_")).toBe(true);
    expect(asArray(createdFaq.similarQuestions)).toEqual([
      "SSO callback URL 在哪里设置",
      "OIDC redirect URI 配置位置",
    ]);

    const listFaqRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/faqs`,
      { token: fullApiKey },
    );
    expect(listFaqRes.status).toBe(200);
    const listedFaqs = asArray(listFaqRes.json?.items).map(asRecord);
    expect(listedFaqs.some((item) => item.id === faqId)).toBe(true);

    const mcpFaqRes = await mcpRpc(baseUrl, fullApiKey, "tools/call", {
      name: "kb_list_faqs",
      arguments: { kbId: faqKbId },
    });
    expect(mcpFaqRes.status).toBe(200);
    const mcpFaqPayload = parseToolPayload(mcpFaqRes.json);
    expect(
      asArray(mcpFaqPayload.items)
        .map(asRecord)
        .some((item) => item.id === faqId),
    ).toBe(true);

    const faqSearchRes = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: faqKbId,
        query: "SSO callback URL 在哪里设置",
        mode: "bm25",
      },
    });
    expect(faqSearchRes.status).toBe(200);
    const faqSearchHits = asArray(faqSearchRes.json?.results).map(asRecord);
    expect(faqSearchHits.length).toBeGreaterThan(0);
    expect(faqSearchHits[0]?.page).toBe(`faq/${faqId}`);

    await Bun.sleep(50);
    const afterSearchFaqs = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/faqs`,
      { token: fullApiKey },
    );
    expect(afterSearchFaqs.status).toBe(200);
    const updatedFaq = asArray(afterSearchFaqs.json?.items)
      .map(asRecord)
      .find((item) => item.id === faqId);
    expect(Number(updatedFaq?.hitCount)).toBeGreaterThanOrEqual(1);

    const faqReadRes = await httpRequest(baseUrl, "/api/v1/read", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: faqKbId,
        page: `faq/${faqId}`,
        sections: ["faq"],
        includeProvenance: true,
      },
    });
    expect(faqReadRes.status).toBe(200);
    expect(faqReadRes.json?.page).toBe(`faq/${faqId}`);
    const readSections = asArray(faqReadRes.json?.sections).map(asRecord);
    expect(readSections.length).toBe(1);
    expect(String(readSections[0]?.content)).toContain(
      "https://kb.example.com/auth/callback",
    );
    const readProvenance = asRecord(faqReadRes.json?.provenance);
    expect(
      asArray(readProvenance.sources)
        .map(asRecord)
        .some((s) => s.resource === ssoPagePath),
    ).toBe(true);

    const chatRes = await httpRequest(baseUrl, "/api/v1/chat", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: faqKbId,
        mode: "fallback",
        messages: [
          {
            role: "user",
            content: "SSO 回调超时时间默认是多少秒？",
          },
        ],
      },
    });
    expect(chatRes.status).toBe(200);

    const sessionsRes = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/chat/sessions?kbId=${faqKbId}`,
      { token: fullApiKey },
    );
    expect(sessionsRes.status).toBe(200);
    const chatSessionId = String(
      asRecord(asArray(sessionsRes.json?.sessions)[0]).id,
    );

    const detailRes = await httpRequest(
      baseUrl,
      `/api/v1/chat/sessions/${chatSessionId}`,
      { token: fullApiKey },
    );
    expect(detailRes.status).toBe(200);
    const assistantMsg = asArray(detailRes.json?.messages)
      .map(asRecord)
      .find((m) => m.role === "assistant");
    expect(assistantMsg).toBeDefined();
    const assistantMessageId = String(assistantMsg?.id);

    const feedbackRes = await httpRequest(
      baseUrl,
      `/api/v1/chat/messages/${assistantMessageId}/feedback`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          rating: "down",
          tags: ["incomplete"],
          comment: "Missing default SSO callback timeout value",
          targetKbId: faqKbId,
          targetPage: ssoPagePath,
        },
      },
    );
    expect(feedbackRes.status).toBe(201);
    const feedbackId = String(asRecord(feedbackRes.json?.feedback).id);

    const fromFeedbackRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/faqs/from-feedback`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          feedbackId,
          answer:
            "SSO 回调默认超时为 30 秒，可通过环境变量 OIDC_CALLBACK_TIMEOUT_SEC 调整。",
          similarQuestions: ["OIDC callback timeout 默认值"],
        },
      },
    );
    expect(fromFeedbackRes.status).toBe(201);
    const feedbackFaq = asRecord(fromFeedbackRes.json?.faq);
    const resolvedFeedback = asRecord(fromFeedbackRes.json?.feedback);
    expect(String(feedbackFaq.id).startsWith("faq_")).toBe(true);
    expect(String(feedbackFaq.question)).toContain("SSO 回调超时");
    expect(resolvedFeedback.id).toBe(feedbackId);
    expect(resolvedFeedback.governanceStatus).toBe("resolved");

    const resolvedListRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${faqKbId}/feedback?status=resolved`,
      { token: fullApiKey },
    );
    expect(resolvedListRes.status).toBe(200);
    expect(
      asArray(resolvedListRes.json?.feedback)
        .map(asRecord)
        .some((item) => item.id === feedbackId),
    ).toBe(true);
  });

  test("Wave H: multi-turn conversational query rewrite resolves ZH/EN pronoun coreference to grounded citations", async () => {
    const kbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Multi-Turn Query Rewrite KB",
          description: "KB verifying pronoun coreference query rewriting",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(kbRes.status).toBe(201);
    const rewriteKbId = String(asRecord(kbRes.json?.kb).id);

    const redisPagePath = "architecture/redis-cache.md";
    const sessionTokenPagePath = "architecture/session-token.md";

    for (const page of [
      {
        path: redisPagePath,
        markdown: `---
type: 架构设计
title: Redis Cache
description: Distributed Redis cache TTL configuration and eviction behavior.
status: stable
---

# Redis Cache

## 默认超时配置

Redis Cache 的默认超时通过环境变量 \`REDIS_CACHE_TTL_SEC\` 配置，默认值为 300 秒。
`,
      },
      {
        path: sessionTokenPagePath,
        markdown: `---
type: 架构设计
title: Session Token
description: Session token expiration policy and renewal workflow.
status: stable
---

# Session Token

## Token Expiration

When a Session Token expires, the gateway rejects requests with HTTP 401 and prompts renewal via refresh token.
`,
      },
    ]) {
      const res = await httpRequest(
        baseUrl,
        `/api/v1/kbs/${rewriteKbId}/pages/content`,
        {
          method: "PUT",
          cookie: ownerCookie,
          origin: baseUrl,
          body: {
            path: page.path,
            markdown: page.markdown,
            message: `Seed ${page.path}`,
          },
        },
      );
      expect(res.status).toBe(200);
    }

    const zhAskRes = await httpRequest(baseUrl, "/api/v1/ask", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: rewriteKbId,
        mode: "fallback",
        stream: false,
        history: [
          { role: "user", content: "介绍一下 Redis Cache 的架构设计" },
          {
            role: "assistant",
            content: "Redis Cache 负责缓存热点检索结果和会话状态。",
          },
        ],
        question: "它的默认超时怎么配？",
      },
    });
    expect(zhAskRes.status).toBe(200);
    const zhCitations = asArray(zhAskRes.json?.citations).map(asRecord);
    expect(zhCitations.some((c) => c.page === redisPagePath)).toBe(true);
    expect(String(zhAskRes.json?.answer)).toContain("REDIS_CACHE_TTL_SEC");

    const enAskRes = await httpRequest(baseUrl, "/api/v1/ask", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: rewriteKbId,
        mode: "fallback",
        stream: false,
        history: [
          { role: "user", content: "How does Session Token work?" },
          {
            role: "assistant",
            content:
              "Session Token authenticates API requests with a bounded lifetime.",
          },
        ],
        question: "What happens when it expires?",
      },
    });
    expect(enAskRes.status).toBe(200);
    const enCitations = asArray(enAskRes.json?.citations).map(asRecord);
    expect(enCitations.some((c) => c.page === sessionTokenPagePath)).toBe(true);
    expect(String(enAskRes.json?.answer)).toContain("HTTP 401");
  });

  test("POST /api/v1/kbs/:kbId/import/okf imports exported bundle in merge/replace modes, rejects traversal and viewer role", async () => {
    const exportRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/export/okf`,
      { token: fullApiKey },
    );
    expect(exportRes.status).toBe(200);
    const exportedFiles = asArray(exportRes.json?.files).map(asRecord);
    expect(exportedFiles.length).toBeGreaterThanOrEqual(3);

    const freshKbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Imported Target KB",
          description: "Fresh KB for OKF bundle import verification",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(freshKbRes.status).toBe(201);
    const importKbId = String(asRecord(freshKbRes.json?.kb).id);

    const extraPagePath = "concepts/temporary-extra.md";
    const seedExtraRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/pages/content`,
      {
        method: "PUT",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: extraPagePath,
          markdown: `---
type: 业务概念
title: Temporary Extra Page
description: Page present before import to test merge vs replace.
status: draft
---

# Temporary Extra Page

Unique temporary extra marker zzz-temp-extra-987.
`,
          message: "Seed extra page before merge",
        },
      },
    );
    expect(seedExtraRes.status).toBe(200);

    const mergeRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/import/okf`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          mode: "merge",
          files: exportedFiles.map((file) => ({
            path: String(file.path),
            content: String(file.content),
          })),
          commitMessage: "Merge exported bundle",
        },
      },
    );
    expect(mergeRes.status).toBe(200);
    expect(mergeRes.json?.kbId).toBe(importKbId);
    expect(mergeRes.json?.mode).toBe("merge");
    expect(Number(mergeRes.json?.importedFiles)).toBe(exportedFiles.length);
    expect(Number(mergeRes.json?.removedFiles)).toBe(0);
    expect(Number(mergeRes.json?.pageCount)).toBeGreaterThanOrEqual(4);

    const mergedPagesRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/pages`,
      { token: fullApiKey },
    );
    expect(mergedPagesRes.status).toBe(200);
    const mergedPagePaths = asArray(mergedPagesRes.json?.pages).map((p) =>
      String(asRecord(p).path),
    );
    expect(mergedPagePaths).toContain(authPagePath);
    expect(mergedPagePaths).toContain(extraPagePath);

    const searchAfterMerge = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: importKbId,
        query: "HMAC-SHA256 signatures",
        mode: "bm25",
      },
    });
    expect(searchAfterMerge.status).toBe(200);
    const mergeHits = asArray(searchAfterMerge.json?.results).map(asRecord);
    expect(mergeHits.some((hit) => hit.page === authPagePath)).toBe(true);

    const replaceRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/import/okf`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          mode: "replace",
          files: exportedFiles.map((file) => ({
            path: String(file.path),
            content: String(file.content),
          })),
          commitMessage: "Replace with exported bundle",
        },
      },
    );
    expect(replaceRes.status).toBe(200);
    expect(replaceRes.json?.mode).toBe("replace");
    expect(Number(replaceRes.json?.removedFiles)).toBe(1);

    const replacedPagesRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/pages`,
      { token: fullApiKey },
    );
    expect(replacedPagesRes.status).toBe(200);
    const replacedPagePaths = asArray(replacedPagesRes.json?.pages).map((p) =>
      String(asRecord(p).path),
    );
    expect(replacedPagePaths).toContain(authPagePath);
    expect(replacedPagePaths).not.toContain(extraPagePath);

    const traversalRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/import/okf`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          mode: "merge",
          files: [
            {
              path: "../evil.md",
              content: "# Evil",
            },
          ],
        },
      },
    );
    expect(traversalRes.status).toBe(400);

    const viewerKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Import Viewer Key",
          role: "viewer",
          scopes: ["kb:read"],
        },
      },
    );
    expect(viewerKeyRes.status).toBe(201);
    const viewerKey = String(viewerKeyRes.json?.secretKey);

    const viewerImportRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${importKbId}/import/okf`,
      {
        method: "POST",
        token: viewerKey,
        body: {
          mode: "merge",
          files: [
            {
              path: "concepts/viewer-blocked.md",
              content: "# Blocked",
            },
          ],
        },
      },
    );
    expect(viewerImportRes.status).toBe(403);
  });

  test("POST /api/v1/kbs/:kbId/pages/move rewrites prose links, preserves fenced code blocks, migrates claims, updates search, and enforces 409/404", async () => {
    const moveKbRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Page Move Link Rewrite KB",
          description:
            "KB verifying page move, link rewriting, and claims migration",
          mode: "code",
          language: "zh-CN",
        },
      },
    );
    expect(moveKbRes.status).toBe(201);
    const moveKbId = String(asRecord(moveKbRes.json?.kb).id);

    const setupPath = "guides/setup.md";
    const oldAuthPath = "drafts/old-auth.md";
    const newAuthPath = "architecture/auth-v2.md";
    const overviewPath = "guides/overview.md";

    for (const seed of [
      {
        path: setupPath,
        markdown: `---
type: 运维手册
title: Setup Guide
description: Initial workspace setup instructions.
status: stable
---

# Setup Guide

Configure environment variables before booting the auth gateway.
`,
      },
      {
        path: oldAuthPath,
        markdown: `---
type: 架构设计
title: Auth V2 Migration Spec
description: Authentication v2 token rotation and verifier architecture.
status: stable
---

# Auth V2 Migration Spec

Follow [Setup Guide](../guides/setup.md) before enabling token rotation.

## Tokens

Unique auth-v2 migration sentinel qqq-move-sentinel-741.
`,
      },
      {
        path: overviewPath,
        markdown: `---
type: 运维手册
title: Platform Overview
description: Overview linking to authentication docs and code examples.
status: stable
---

# Platform Overview

Read [Auth](../drafts/old-auth.md#tokens) for the full token contract.

\`\`\`markdown
Keep literal example untouched: [Auth](../drafts/old-auth.md#tokens)
\`\`\`
`,
      },
    ]) {
      const res = await httpRequest(
        baseUrl,
        `/api/v1/kbs/${moveKbId}/pages/content`,
        {
          method: "PUT",
          cookie: ownerCookie,
          origin: baseUrl,
          body: {
            path: seed.path,
            markdown: seed.markdown,
            message: `Seed ${seed.path}`,
          },
        },
      );
      expect(res.status).toBe(200);
    }

    const moveSourceRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/sources`,
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          type: "upload",
          name: "auth-v2-spec.txt",
          filename: "auth-v2-spec.txt",
          mimeType: "text/plain",
          content:
            "Line 1: Auth v2 enforces rotating signing keys with 15 minute TTL.\nLine 2: Expired keys are rejected immediately.\n",
        },
      },
    );
    expect(moveSourceRes.status).toBe(201);
    const moveSourceId = String(asRecord(moveSourceRes.json?.source).id);

    const addClaimRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/claims`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          path: oldAuthPath,
          operations: [
            {
              op: "add",
              statement:
                "Auth v2 enforces rotating signing keys with 15 minute TTL.",
              evidence: [{ resource: `doc://${moveSourceId}#L1-L2` }],
            },
          ],
        },
      },
    );
    expect(addClaimRes.status).toBe(200);
    const originalClaimId = String(
      asRecord(asArray(addClaimRes.json?.claims)[0]).id,
    );
    expect(originalClaimId.length).toBeGreaterThan(0);

    const moveRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/move`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          fromPath: oldAuthPath,
          toPath: newAuthPath,
          rewriteLinks: true,
          commitMessage: "Promote old-auth draft to architecture/auth-v2",
        },
      },
    );
    expect(moveRes.status).toBe(200);
    expect(moveRes.json?.kbId).toBe(moveKbId);
    expect(moveRes.json?.fromPath).toBe(oldAuthPath);
    expect(moveRes.json?.toPath).toBe(newAuthPath);
    expect(asArray(moveRes.json?.rewrittenPages)).toContain(overviewPath);

    const overviewAfterRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/content?path=${encodeURIComponent(overviewPath)}`,
      { token: fullApiKey },
    );
    expect(overviewAfterRes.status).toBe(200);
    const overviewContent = String(
      asRecord(overviewAfterRes.json?.page).markdown,
    );
    expect(overviewContent).toContain(
      "Read [Auth](../architecture/auth-v2.md#tokens) for the full token contract.",
    );
    expect(overviewContent).toContain(
      "Keep literal example untouched: [Auth](../drafts/old-auth.md#tokens)",
    );

    const movedPageRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/content?path=${encodeURIComponent(newAuthPath)}`,
      { token: fullApiKey },
    );
    expect(movedPageRes.status).toBe(200);
    const movedPageContent = String(asRecord(movedPageRes.json?.page).markdown);
    expect(movedPageContent).toContain("[Setup Guide](../guides/setup.md)");
    const migratedClaims = asArray(movedPageRes.json?.claims).map(asRecord);
    expect(migratedClaims.some((claim) => claim.id === originalClaimId)).toBe(
      true,
    );

    const searchMovedRes = await httpRequest(baseUrl, "/api/v1/search", {
      method: "POST",
      token: fullApiKey,
      body: {
        kbId: moveKbId,
        query: "qqq-move-sentinel-741",
        mode: "bm25",
      },
    });
    expect(searchMovedRes.status).toBe(200);
    const movedHits = asArray(searchMovedRes.json?.results).map(asRecord);
    expect(movedHits.some((hit) => hit.page === newAuthPath)).toBe(true);
    expect(movedHits.some((hit) => hit.page === oldAuthPath)).toBe(false);

    const conflictMoveRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/move`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          fromPath: newAuthPath,
          toPath: overviewPath,
        },
      },
    );
    expect(conflictMoveRes.status).toBe(409);

    const missingSourceMoveRes = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${moveKbId}/pages/move`,
      {
        method: "POST",
        token: fullApiKey,
        body: {
          fromPath: "drafts/non-existent.md",
          toPath: "architecture/never-created.md",
        },
      },
    );
    expect(missingSourceMoveRes.status).toBe(404);
  });

  test("CLI smoke checks: kb --help lists import and page --help lists move", async () => {
    const runHelp = async (args: string[]) => {
      const proc = Bun.spawn(["node", CLI_DIST_ENTRY, ...args], {
        cwd: REPO_ROOT,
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

    const kbHelp = await runHelp(["kb", "--help"]);
    expect(kbHelp.exitCode).toBe(0);
    expect(kbHelp.stdout).toContain("import");

    const pageHelp = await runHelp(["page", "--help"]);
    expect(pageHelp.exitCode).toBe(0);
    expect(pageHelp.stdout).toContain("move");
  });
});
