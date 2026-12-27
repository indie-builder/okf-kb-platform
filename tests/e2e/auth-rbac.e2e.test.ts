import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createServerRuntime,
  type ServerRuntime,
} from "../../apps/server/src/app.js";
import { loadConfig } from "../../apps/server/src/config.js";

const DEV_API_KEY = "okf_dev_prod_rejected_key";
const PROD_SECRET = "e2e-prod-auth-rbac-strong-secret-0123456789abcdef";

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
  const setCookies = headers.getSetCookie();
  for (const header of setCookies) {
    const match = /(okf_session=[^;]+)/u.exec(header);
    if (match?.[1]) {
      return match[1];
    }
  }
  const single = headers.get("set-cookie");
  if (single) {
    const match = /(okf_session=[^;]+)/u.exec(single);
    if (match?.[1]) {
      return match[1];
    }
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
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };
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

describe("Auth, Session, and Fine-Grained RBAC E2E (production mode)", () => {
  let runtime: ServerRuntime | null = null;
  let httpServer: ReturnType<typeof Bun.serve> | null = null;
  let baseUrl = "";

  const ownerEmail = "owner@acme.test";
  const ownerPassword = "OwnerPassword123!";
  let ownerUserId = "";
  let ownerMemberId = "";
  let ownerCookie = "";

  const adminEmail = "admin@acme.test";
  const adminPassword = "AdminPassword123!";
  let adminUserId = "";
  let adminMemberId = "";
  let adminCookie = "";

  const editorEmail = "editor@acme.test";
  const editorPassword = "EditorPassword123!";
  let editorUserId = "";
  let editorCookie = "";

  let kbAId = "";
  let kbBId = "";
  let kbCId = "";
  const pagePath = "concepts/security-architecture.md";

  beforeAll(async () => {
    const dataDir = createTempDir("okfkb-auth-rbac-e2e-");
    const config = loadConfig({
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: dataDir,
      API_KEY_SECRET: PROD_SECRET,
      DEV_API_KEY,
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
  }, 30_000);

  afterAll(async () => {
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

  test("rejects unauthenticated requests and DEV_API_KEY in production", async () => {
    const unauth = await httpRequest(baseUrl, "/api/v1/workspaces");
    expect(unauth.status).toBe(401);

    const devKeyAttempt = await httpRequest(baseUrl, "/api/v1/workspaces", {
      token: DEV_API_KEY,
    });
    expect(devKeyAttempt.status).toBe(401);

    const devKeyHeaderAttempt = await httpRequest(
      baseUrl,
      "/api/v1/workspaces",
      {
        headers: { "X-API-Key": DEV_API_KEY },
      },
    );
    expect(devKeyHeaderAttempt.status).toBe(401);
  });

  test("first-run auth status, setup bootstrap, cookie flags, and duplicate setup rejection", async () => {
    const beforeStatus = await httpRequest(baseUrl, "/api/v1/auth/status");
    expect(beforeStatus.status).toBe(200);
    expect(beforeStatus.json?.authRequired).toBe(true);
    expect(beforeStatus.json?.setupRequired).toBe(true);

    const setupRes = await httpRequest(baseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.1" },
      body: {
        email: ownerEmail,
        name: "Platform Owner",
        password: ownerPassword,
        workspaceName: "Acme Primary",
      },
    });
    expect(setupRes.status).toBe(201);
    const setupUser = asRecord(setupRes.json?.user);
    const setupWs = asRecord(setupRes.json?.workspace);
    expect(setupUser.email).toBe(ownerEmail);
    expect(setupUser.systemRole).toBe("platform_admin");
    expect(setupWs.id).toBe("ws-default");
    expect(setupWs.name).toBe("Acme Primary");
    ownerUserId = String(setupUser.id);

    const rawSetCookie = setupRes.headers.getSetCookie().join("; ");
    expect(rawSetCookie).toContain("okf_session=okf_ses_");
    expect(rawSetCookie.toLowerCase()).toContain("httponly");
    expect(rawSetCookie.toLowerCase()).toContain("secure");
    expect(rawSetCookie.toLowerCase()).toContain("samesite=lax");
    ownerCookie = extractSessionCookie(setupRes.headers);

    const afterStatus = await httpRequest(baseUrl, "/api/v1/auth/status");
    expect(afterStatus.status).toBe(200);
    expect(afterStatus.json?.setupRequired).toBe(false);

    const duplicateSetup = await httpRequest(baseUrl, "/api/v1/auth/setup", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.1" },
      body: {
        email: "second@acme.test",
        name: "Intruder",
        password: "AnotherPassword123!",
      },
    });
    expect(duplicateSetup.status).toBe(403);

    const wsDetail = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
      {
        cookie: ownerCookie,
      },
    );
    expect(wsDetail.status).toBe(200);
    const members = asArray(wsDetail.json?.members).map(asRecord);
    const ownerMember = members.find((m) => m.userId === ownerUserId);
    expect(ownerMember).toBeDefined();
    expect(ownerMember?.role).toBe("owner");
    ownerMemberId = String(ownerMember?.id);
  });

  test("enforces cookie CSRF defense on mutations while allowing same-origin", async () => {
    const missingOrigin = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
      {
        method: "PATCH",
        cookie: ownerCookie,
        body: { name: "Blocked Missing Origin" },
      },
    );
    expect(missingOrigin.status).toBe(403);

    const crossSiteFetch = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: baseUrl,
        headers: { "Sec-Fetch-Site": "cross-site" },
        body: { name: "Blocked Cross Site" },
      },
    );
    expect(crossSiteFetch.status).toBe(403);

    const mismatchedOrigin = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: "https://evil.example",
        headers: { "Sec-Fetch-Site": "same-origin" },
        body: { name: "Blocked Bad Origin" },
      },
    );
    expect(mismatchedOrigin.status).toBe(403);

    const sameOriginRename = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default",
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: baseUrl,
        headers: { "Sec-Fetch-Site": "same-origin" },
        body: { name: "Acme Renamed" },
      },
    );
    expect(sameOriginRename.status).toBe(200);
    expect(asRecord(sameOriginRename.json?.workspace).name).toBe(
      "Acme Renamed",
    );
  });

  test("workspace creation policy, invitation lifecycle, and atomic ownership transfer", async () => {
    const ownerScopedKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { name: "Owner Scoped Key", role: "owner" },
      },
    );
    expect(ownerScopedKeyRes.status).toBe(201);
    const ownerScopedKey = String(ownerScopedKeyRes.json?.secretKey);

    const apiKeyCreateWs = await httpRequest(baseUrl, "/api/v1/workspaces", {
      method: "POST",
      token: ownerScopedKey,
      body: { name: "API Key Workspace" },
    });
    expect(apiKeyCreateWs.status).toBe(403);

    const inviteAdminRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/invitations",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { email: adminEmail, role: "admin" },
      },
    );
    expect(inviteAdminRes.status).toBe(201);
    const inviteUrl = String(inviteAdminRes.json?.inviteUrl);
    expect(inviteUrl.startsWith("/invite/okf_inv_")).toBe(true);
    const adminInviteToken = inviteUrl.replace("/invite/", "");

    const inspectInvite = await httpRequest(
      baseUrl,
      `/api/v1/auth/invitations/${adminInviteToken}`,
    );
    expect(inspectInvite.status).toBe(200);
    expect(inspectInvite.json?.workspaceName).toBe("Acme Renamed");
    expect(inspectInvite.json?.role).toBe("admin");
    expect(inspectInvite.json?.userExists).toBe(false);
    expect(typeof inspectInvite.json?.emailMasked).toBe("string");

    const acceptAdmin = await httpRequest(
      baseUrl,
      `/api/v1/auth/invitations/${adminInviteToken}/accept`,
      {
        method: "POST",
        headers: { "X-Forwarded-For": "10.0.0.2" },
        body: { name: "Workspace Admin", password: adminPassword },
      },
    );
    expect(acceptAdmin.status).toBe(200);
    const acceptedAdminUser = asRecord(acceptAdmin.json?.user);
    const acceptedAdminMember = asRecord(acceptAdmin.json?.member);
    expect(acceptedAdminUser.email).toBe(adminEmail);
    expect(acceptedAdminUser.systemRole).toBe("user");
    expect(acceptedAdminMember.role).toBe("admin");
    adminUserId = String(acceptedAdminUser.id);
    adminMemberId = String(acceptedAdminMember.id);
    adminCookie = extractSessionCookie(acceptAdmin.headers);

    const reuseInvite = await httpRequest(
      baseUrl,
      `/api/v1/auth/invitations/${adminInviteToken}/accept`,
      {
        method: "POST",
        headers: { "X-Forwarded-For": "10.0.0.2" },
        body: { name: "Replay User", password: "ReplayPassword123!" },
      },
    );
    expect(reuseInvite.status).toBe(409);

    const humanCreateWs = await httpRequest(baseUrl, "/api/v1/workspaces", {
      method: "POST",
      cookie: adminCookie,
      origin: baseUrl,
      body: { name: "Admin Owned Team", slug: "admin-owned-team" },
    });
    expect(humanCreateWs.status).toBe(201);
    const teamWsId = String(asRecord(humanCreateWs.json?.workspace).id);

    const disableSoleWsOwner = await httpRequest(
      baseUrl,
      `/api/v1/admin/users/${adminUserId}`,
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { status: "disabled" },
      },
    );
    expect(disableSoleWsOwner.status).toBe(409);

    const inviteEditorRes = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/${teamWsId}/invitations`,
      {
        method: "POST",
        cookie: adminCookie,
        origin: baseUrl,
        body: { email: editorEmail, role: "editor" },
      },
    );
    expect(inviteEditorRes.status).toBe(201);
    const editorInviteToken = String(inviteEditorRes.json?.inviteUrl).replace(
      "/invite/",
      "",
    );

    const acceptEditor = await httpRequest(
      baseUrl,
      `/api/v1/auth/invitations/${editorInviteToken}/accept`,
      {
        method: "POST",
        headers: { "X-Forwarded-For": "10.0.0.3" },
        body: { name: "Team Editor", password: editorPassword },
      },
    );
    expect(acceptEditor.status).toBe(200);
    editorUserId = String(asRecord(acceptEditor.json?.user).id);
    const editorTeamMemberId = String(asRecord(acceptEditor.json?.member).id);
    editorCookie = extractSessionCookie(acceptEditor.headers);

    const transferRes = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/${teamWsId}/transfer-ownership`,
      {
        method: "POST",
        cookie: adminCookie,
        origin: baseUrl,
        body: {
          targetMemberId: editorTeamMemberId,
          demoteSelfTo: "admin",
        },
      },
    );
    expect(transferRes.status).toBe(200);
    const transferredMembers = asArray(transferRes.json?.members).map(asRecord);
    const newOwner = transferredMembers.find((m) => m.userId === editorUserId);
    const formerOwner = transferredMembers.find(
      (m) => m.userId === adminUserId,
    );
    expect(newOwner?.role).toBe("owner");
    expect(formerOwner?.role).toBe("admin");

    const formerOwnerDeleteWs = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/${teamWsId}`,
      {
        method: "DELETE",
        cookie: adminCookie,
        origin: baseUrl,
      },
    );
    expect(formerOwnerDeleteWs.status).toBe(403);

    const newOwnerRenameWs = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/${teamWsId}`,
      {
        method: "PATCH",
        cookie: editorCookie,
        origin: baseUrl,
        body: { name: "Editor Owned Team" },
      },
    );
    expect(newOwnerRenameWs.status).toBe(200);
    expect(asRecord(newOwnerRenameWs.json?.workspace).name).toBe(
      "Editor Owned Team",
    );
  });

  test("enforces anti-escalation and atomic last-owner protection", async () => {
    const adminAddOwner = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/members",
      {
        method: "POST",
        cookie: adminCookie,
        origin: baseUrl,
        body: { email: "rogue-owner@acme.test", role: "owner" },
      },
    );
    expect(adminAddOwner.status).toBe(403);

    const adminPromoteSelf = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${adminMemberId}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        origin: baseUrl,
        body: { role: "owner" },
      },
    );
    expect(adminPromoteSelf.status).toBe(403);

    const adminDemoteOwner = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${ownerMemberId}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        origin: baseUrl,
        body: { role: "viewer" },
      },
    );
    expect(adminDemoteOwner.status).toBe(403);

    const adminRemoveOwner = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${ownerMemberId}`,
      {
        method: "DELETE",
        cookie: adminCookie,
        origin: baseUrl,
      },
    );
    expect(adminRemoveOwner.status).toBe(403);

    const adminMintOwnerKey = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: adminCookie,
        origin: baseUrl,
        body: { name: "Escalated Owner Key", role: "owner" },
      },
    );
    expect(adminMintOwnerKey.status).toBe(403);

    const scopedAdminKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: adminCookie,
        origin: baseUrl,
        body: {
          name: "Workspace Admin Only Key",
          role: "admin",
          scopes: ["workspace:admin"],
        },
      },
    );
    expect(scopedAdminKeyRes.status).toBe(201);
    const scopedAdminSecret = String(scopedAdminKeyRes.json?.secretKey);

    const escalateScopeKey = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        token: scopedAdminSecret,
        body: {
          name: "Wider Scope Key",
          role: "admin",
          scopes: ["workspace:admin", "kb:write"],
        },
      },
    );
    expect(escalateScopeKey.status).toBe(403);

    const demoteSoleOwner = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${ownerMemberId}`,
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { role: "admin" },
      },
    );
    expect(demoteSoleOwner.status).toBe(409);

    const removeSoleOwner = await httpRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/members/${ownerMemberId}`,
      {
        method: "DELETE",
        cookie: ownerCookie,
        origin: baseUrl,
      },
    );
    expect(removeSoleOwner.status).toBe(409);

    const disableSolePlatformAdmin = await httpRequest(
      baseUrl,
      `/api/v1/admin/users/${ownerUserId}`,
      {
        method: "PATCH",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { status: "disabled" },
      },
    );
    expect(disableSolePlatformAdmin.status).toBe(409);
  });

  test("enforces scoped API keys (role ∩ scopes + allowedKbIds) across REST, pre-SSE ask/chat, and Remote MCP", async () => {
    const createKbA = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { name: "Alpha KB", slug: "alpha-kb", mode: "docs" },
      },
    );
    expect(createKbA.status).toBe(201);
    kbAId = String(asRecord(createKbA.json?.kb).id);

    const createKbB = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { name: "Beta Secret KB", slug: "beta-secret-kb", mode: "docs" },
      },
    );
    expect(createKbB.status).toBe(201);
    kbBId = String(asRecord(createKbB.json?.kb).id);

    const createKbC = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: { name: "Gamma Disposable KB", slug: "gamma-kb", mode: "docs" },
      },
    );
    expect(createKbC.status).toBe(201);
    kbCId = String(asRecord(createKbC.json?.kb).id);

    const upsertPageA = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/content`,
      {
        method: "PUT",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: pagePath,
          markdown: `---
title: Security Architecture
description: Fine-grained RBAC and API key scopes
type: concept
okf_version: "0.3"
tags:
  - security
  - rbac
---

# Security Architecture

## Token Scoping

Scoped API keys enforce the intersection of workspace role and explicit scopes alongside allowedKbIds.
`,
        },
      },
    );
    expect(upsertPageA.status).toBe(200);

    const upsertPageB = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbBId}/pages/content`,
      {
        method: "PUT",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          path: pagePath,
          markdown: `---
title: Beta Restricted Guide
description: Confidential beta architecture
type: concept
okf_version: "0.3"
tags:
  - confidential
---

# Beta Restricted Guide

## Restricted Secrets

This content belongs strictly to Beta Secret KB.
`,
        },
      },
    );
    expect(upsertPageB.status).toBe(200);

    const readOnlyKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Editor ReadOnly Alpha",
          role: "editor",
          scopes: ["kb:read"],
          allowedKbIds: [kbAId],
        },
      },
    );
    expect(readOnlyKeyRes.status).toBe(201);
    const readOnlyKey = String(readOnlyKeyRes.json?.secretKey);

    const listKbsScoped = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      { token: readOnlyKey },
    );
    expect(listKbsScoped.status).toBe(200);
    const visibleKbIds = asArray(listKbsScoped.json?.kbs).map((kb) =>
      String(asRecord(kb).id),
    );
    expect(visibleKbIds).toEqual([kbAId]);

    const readAllowedKb = await httpRequest(baseUrl, `/api/v1/kbs/${kbAId}`, {
      token: readOnlyKey,
    });
    expect(readAllowedKb.status).toBe(200);

    const readDeniedKb = await httpRequest(baseUrl, `/api/v1/kbs/${kbBId}`, {
      token: readOnlyKey,
    });
    expect(readDeniedKb.status).toBe(403);

    const verifyBlockedByScope = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/verify`,
      {
        method: "POST",
        token: readOnlyKey,
        body: { path: pagePath, note: "Should be blocked by kb:read scope" },
      },
    );
    expect(verifyBlockedByScope.status).toBe(403);

    const deleteBlockedByScope = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}`,
      {
        method: "DELETE",
        token: readOnlyKey,
      },
    );
    expect(deleteBlockedByScope.status).toBe(403);

    const askDeniedSse = await httpRequest(baseUrl, "/api/v1/ask", {
      method: "POST",
      token: readOnlyKey,
      headers: { Accept: "text/event-stream" },
      body: {
        kbId: kbBId,
        question: "What are the restricted secrets?",
        stream: true,
      },
    });
    expect(askDeniedSse.status).toBe(403);
    expect(askDeniedSse.headers.get("content-type")).toContain(
      "application/json",
    );

    const askAllowedSse = await httpRequest(baseUrl, "/api/v1/ask", {
      method: "POST",
      token: readOnlyKey,
      headers: { Accept: "text/event-stream" },
      body: {
        kbId: kbAId,
        question: "How does token scoping work?",
        stream: true,
        mode: "fallback",
      },
    });
    expect(askAllowedSse.status).toBe(200);
    expect(askAllowedSse.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(askAllowedSse.text).toContain('"type":"done"');

    const chatDeniedSse = await httpRequest(baseUrl, "/api/v1/chat", {
      method: "POST",
      token: readOnlyKey,
      body: {
        kbId: kbBId,
        messages: [{ role: "user", content: "Tell me about beta secrets" }],
        mode: "fallback",
      },
    });
    expect(chatDeniedSse.status).toBe(403);
    expect(chatDeniedSse.headers.get("content-type")).toContain(
      "application/json",
    );

    const chatAllowedSse = await httpRequest(baseUrl, "/api/v1/chat", {
      method: "POST",
      token: readOnlyKey,
      body: {
        kbId: kbAId,
        messages: [{ role: "user", content: "How does token scoping work?" }],
        mode: "fallback",
      },
    });
    expect(chatAllowedSse.status).toBe(200);
    expect(chatAllowedSse.headers.get("x-vercel-ai-ui-message-stream")).toBe(
      "v1",
    );

    const mcpHeaders = { Accept: "application/json, text/event-stream" };
    const mcpDenied = await httpRequest(
      baseUrl,
      `/mcp?kbId=${encodeURIComponent(kbBId)}`,
      {
        method: "POST",
        token: readOnlyKey,
        headers: mcpHeaders,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "kb_list_kbs", arguments: {} },
        },
      },
    );
    expect(mcpDenied.status).toBe(403);

    const mcpAllowed = await httpRequest(
      baseUrl,
      `/mcp?kbId=${encodeURIComponent(kbAId)}`,
      {
        method: "POST",
        token: readOnlyKey,
        headers: mcpHeaders,
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "kb_list_kbs", arguments: {} },
        },
      },
    );
    expect(mcpAllowed.status).toBe(200);
    const mcpResult = asRecord(mcpAllowed.json?.result);
    expect(mcpResult.isError).not.toBe(true);
    const mcpPayload = JSON.parse(
      String(asRecord(asArray(mcpResult.content)[0]).text),
    ) as Record<string, unknown>;
    const mcpKbs = asArray(mcpPayload.kbs).map(asRecord);
    expect(mcpKbs).toHaveLength(1);
    expect(mcpKbs[0].id).toBe(kbAId);

    const writeNoDeleteKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Admin Write NoDelete Alpha",
          role: "admin",
          scopes: ["kb:read", "kb:write"],
          allowedKbIds: [kbAId],
        },
      },
    );
    expect(writeNoDeleteKeyRes.status).toBe(201);
    const writeNoDeleteKey = String(writeNoDeleteKeyRes.json?.secretKey);

    const verifyAllowed = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/verify`,
      {
        method: "POST",
        token: writeNoDeleteKey,
        body: { path: pagePath, note: "Verified with kb:write scope" },
      },
    );
    expect(verifyAllowed.status).toBe(200);

    const verifyDeniedKb = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbBId}/pages/verify`,
      {
        method: "POST",
        token: writeNoDeleteKey,
        body: { path: pagePath, note: "Outside allowedKbIds" },
      },
    );
    expect(verifyDeniedKb.status).toBe(403);

    const deleteMissingKbAdminScope = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}`,
      {
        method: "DELETE",
        token: writeNoDeleteKey,
      },
    );
    expect(deleteMissingKbAdminScope.status).toBe(403);

    const viewerWithAdminScopesRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Viewer Broad Scopes",
          role: "viewer",
          scopes: ["kb:read", "kb:write", "kb:admin"],
          allowedKbIds: [kbAId],
        },
      },
    );
    expect(viewerWithAdminScopesRes.status).toBe(201);
    const viewerWithAdminScopesKey = String(
      viewerWithAdminScopesRes.json?.secretKey,
    );

    const viewerVerifyDenied = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbAId}/pages/verify`,
      {
        method: "POST",
        token: viewerWithAdminScopesKey,
        body: { path: pagePath },
      },
    );
    expect(viewerVerifyDenied.status).toBe(403);

    const deleteKbCKeyRes = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        cookie: ownerCookie,
        origin: baseUrl,
        body: {
          name: "Admin Delete Gamma",
          role: "admin",
          scopes: ["kb:read", "kb:admin"],
          allowedKbIds: [kbCId],
        },
      },
    );
    expect(deleteKbCKeyRes.status).toBe(201);
    const deleteKbCKey = String(deleteKbCKeyRes.json?.secretKey);
    const deleteKbCKeyId = String(asRecord(deleteKbCKeyRes.json?.apiKey).id);

    const deleteOtherKbDenied = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbBId}`,
      {
        method: "DELETE",
        token: deleteKbCKey,
      },
    );
    expect(deleteOtherKbDenied.status).toBe(403);

    const deleteAllowedKbC = await httpRequest(
      baseUrl,
      `/api/v1/kbs/${kbCId}`,
      {
        method: "DELETE",
        token: deleteKbCKey,
      },
    );
    expect(deleteAllowedKbC.status).toBe(200);

    const auditAfterDelete = await httpRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/audit-logs?limit=50",
      { cookie: ownerCookie },
    );
    expect(auditAfterDelete.status).toBe(200);
    const logs = asArray(auditAfterDelete.json?.logs).map(asRecord);

    const setupAudit = logs.find((entry) => entry.action === "auth.setup");
    expect(setupAudit).toBeDefined();
    expect(setupAudit?.actorUserId).toBe(ownerUserId);
    expect(setupAudit?.actorEmail).toBe(ownerEmail);
    expect(setupAudit?.authType).toBe("session");

    const renameAudit = logs.find(
      (entry) => entry.action === "workspace.update",
    );
    expect(renameAudit).toBeDefined();
    expect(renameAudit?.actorUserId).toBe(ownerUserId);
    expect(renameAudit?.actorEmail).toBe(ownerEmail);
    expect(renameAudit?.authType).toBe("session");

    const deleteKbAudit = logs.find(
      (entry) => entry.action === "kb.delete" && entry.resourceId === kbCId,
    );
    expect(deleteKbAudit).toBeDefined();
    expect(deleteKbAudit?.actorKeyId).toBe(deleteKbCKeyId);
    expect(deleteKbAudit?.actorUserId).toBe(ownerUserId);
    expect(deleteKbAudit?.authType).toBe("api_key");
  });

  test("CLI session login, /auth/me, password change revoking other sessions, and /auth/logout", async () => {
    const cliLogin1 = await httpRequest(baseUrl, "/api/v1/auth/login", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.4" },
      body: {
        email: adminEmail,
        password: adminPassword,
        clientType: "cli",
      },
    });
    expect(cliLogin1.status).toBe(200);
    const cliToken1 = String(cliLogin1.json?.token);
    expect(cliToken1.startsWith("okf_ses_")).toBe(true);
    expect(cliLogin1.headers.getSetCookie()).toHaveLength(0);

    const cliLogin2 = await httpRequest(baseUrl, "/api/v1/auth/login", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.4" },
      body: {
        email: adminEmail,
        password: adminPassword,
        clientType: "cli",
      },
    });
    expect(cliLogin2.status).toBe(200);
    const cliToken2 = String(cliLogin2.json?.token);
    expect(cliToken2.startsWith("okf_ses_")).toBe(true);
    expect(cliToken2).not.toBe(cliToken1);

    const meRes = await httpRequest(baseUrl, "/api/v1/auth/me", {
      token: cliToken1,
    });
    expect(meRes.status).toBe(200);
    expect(asRecord(meRes.json?.principal).kind).toBe("session");
    expect(asRecord(meRes.json?.user).email).toBe(adminEmail);
    const meWorkspaces = asArray(meRes.json?.workspaces).map(asRecord);
    const defaultWs = meWorkspaces.find((ws) => ws.id === "ws-default");
    expect(defaultWs?.role).toBe("admin");

    const newAdminPassword = "AdminPasswordRotated456!";
    const changePasswordRes = await httpRequest(
      baseUrl,
      "/api/v1/users/me/password",
      {
        method: "POST",
        token: cliToken1,
        body: {
          currentPassword: adminPassword,
          newPassword: newAdminPassword,
        },
      },
    );
    expect(changePasswordRes.status).toBe(200);

    const currentStillValid = await httpRequest(baseUrl, "/api/v1/auth/me", {
      token: cliToken1,
    });
    expect(currentStillValid.status).toBe(200);

    const otherCliRevoked = await httpRequest(baseUrl, "/api/v1/auth/me", {
      token: cliToken2,
    });
    expect(otherCliRevoked.status).toBe(401);

    const otherWebCookieRevoked = await httpRequest(
      baseUrl,
      "/api/v1/auth/me",
      {
        cookie: adminCookie,
      },
    );
    expect(otherWebCookieRevoked.status).toBe(401);

    const logoutRes = await httpRequest(baseUrl, "/api/v1/auth/logout", {
      method: "POST",
      token: cliToken1,
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await httpRequest(baseUrl, "/api/v1/auth/me", {
      token: cliToken1,
    });
    expect(afterLogout.status).toBe(401);
  });

  test("locks out login after 5 failed attempts with 429 and Retry-After", async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const failed = await httpRequest(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        headers: { "X-Forwarded-For": "10.0.0.99" },
        body: {
          email: editorEmail,
          password: `WrongPassword${attempt}!`,
          clientType: "cli",
        },
      });
      expect(failed.status).toBe(401);
    }

    const fifthFailure = await httpRequest(baseUrl, "/api/v1/auth/login", {
      method: "POST",
      headers: { "X-Forwarded-For": "10.0.0.99" },
      body: {
        email: editorEmail,
        password: "WrongPassword5!",
        clientType: "cli",
      },
    });
    expect(fifthFailure.status).toBe(429);
    expect(Number(fifthFailure.headers.get("retry-after"))).toBeGreaterThan(0);

    const lockedEvenWithCorrectPassword = await httpRequest(
      baseUrl,
      "/api/v1/auth/login",
      {
        method: "POST",
        headers: { "X-Forwarded-For": "10.0.0.100" },
        body: {
          email: editorEmail,
          password: editorPassword,
          clientType: "cli",
        },
      },
    );
    expect(lockedEvenWithCorrectPassword.status).toBe(429);
    expect(
      Number(lockedEvenWithCorrectPassword.headers.get("retry-after")),
    ).toBeGreaterThan(0);
  });
});
