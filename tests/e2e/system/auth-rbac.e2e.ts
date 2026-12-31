import { afterAll, beforeAll, describe, expect, test } from "e2e";
import {
  type ApiClient,
  asRecord,
  createClient,
  extractSessionCookie,
  okfPage,
  type Rec,
  recs,
  TestHarness,
} from "./helpers.js";

const DEV_KEY = "okf_dev_prod_rejected_key";
const PROD_SECRET = "e2e-prod-auth-rbac-strong-secret-0123456789abcdef";
const WS = "/api/v1/workspaces/ws-default";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const xff = (ip: string) => ({ headers: { "X-Forwarded-For": ip } });

describe(
  "Auth, Session, and Fine-Grained RBAC E2E (production mode)",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let baseUrl = "";
    let anon!: ApiClient;
    let owner!: ApiClient;
    let admin!: ApiClient;
    let editor!: ApiClient;

    const ownerEmail = "owner@acme.test";
    const ownerPwd = "OwnerPassword123!";
    const adminEmail = "admin@acme.test";
    const adminPwd = "AdminPassword123!";
    const editorEmail = "editor@acme.test";
    const editorPwd = "EditorPassword123!";
    let ownerUserId = "";
    let ownerMemberId = "";
    let adminUserId = "";
    let adminMemberId = "";
    let adminCookie = "";
    let editorUserId = "";
    let kbAId = "";
    let kbBId = "";
    let kbCId = "";
    const pagePath = "concepts/security-architecture.md";

    const authPost = (sub: string, code: number, body: Rec, ip?: string) =>
      anon.go(
        "POST",
        `/api/v1/auth${sub}`,
        code,
        body,
        ip ? xff(ip) : undefined,
      );
    const keyClient = async (body: Rec) => {
      const k = await owner.createKey(body);
      return { ...k, client: createClient(baseUrl, { token: k.secretKey }) };
    };

    beforeAll(async () => {
      const b = await harness.boot("okfkb-auth-rbac-e2e-", {
        API_KEY_SECRET: PROD_SECRET,
        DEV_API_KEY: DEV_KEY,
      });
      baseUrl = b.baseUrl;
      anon = b.client;
    });

    afterAll(() => harness.cleanup());

    test("rejects unauthenticated requests and DEV_API_KEY in production", async () => {
      await anon.go("GET", "/api/v1/workspaces", 401);
      await anon.go("GET", "/api/v1/workspaces", 401, undefined, {
        token: DEV_KEY,
      });
      await anon.go("GET", "/api/v1/workspaces", 401, undefined, {
        headers: { "X-API-Key": DEV_KEY },
      });
    });

    test("first-run auth status, setup bootstrap, cookie flags, and duplicate setup rejection", async () => {
      const before = await anon.get("/api/v1/auth/status");
      expect([before.authRequired, before.setupRequired]).toEqual([true, true]);

      const setupBody = {
        email: ownerEmail,
        name: "Platform Owner",
        password: ownerPwd,
        workspaceName: "Acme Primary",
      };
      const setup = await authPost("/setup", 201, setupBody, "10.0.0.1");
      const user = asRecord(setup.json?.user);
      const ws = asRecord(setup.json?.workspace);
      expect([user.email, user.systemRole, ws.id, ws.name]).toEqual([
        ownerEmail,
        "platform_admin",
        "ws-default",
        "Acme Primary",
      ]);
      ownerUserId = String(user.id);

      const sc = setup.headers.getSetCookie().join("; ");
      expect(sc).toContain("okf_session=okf_ses_");
      for (const f of ["httponly", "secure", "samesite=lax"])
        expect(sc.toLowerCase()).toContain(f);
      owner = createClient(baseUrl, {
        cookie: extractSessionCookie(setup.headers),
        origin: baseUrl,
      });

      expect((await anon.get("/api/v1/auth/status")).setupRequired).toBe(false);
      await authPost(
        "/setup",
        403,
        {
          email: "second@acme.test",
          name: "Intruder",
          password: "AnotherPassword123!",
        },
        "10.0.0.1",
      );

      const om = recs((await owner.get(WS)).members).find(
        (m) => m.userId === ownerUserId,
      );
      expect(om?.role).toBe("owner");
      ownerMemberId = String(om?.id);
    });

    test("enforces cookie CSRF defense on mutations while allowing same-origin", async () => {
      const sameSite = { "Sec-Fetch-Site": "same-origin" };
      await owner.go(
        "PATCH",
        WS,
        403,
        { name: "Blocked Missing Origin" },
        { origin: undefined },
      );
      await owner.go(
        "PATCH",
        WS,
        403,
        { name: "Blocked Cross Site" },
        { origin: baseUrl, headers: { "Sec-Fetch-Site": "cross-site" } },
      );
      await owner.go(
        "PATCH",
        WS,
        403,
        { name: "Blocked Bad Origin" },
        { origin: "https://evil.example", headers: sameSite },
      );
      const ok = await owner.patch(WS, { name: "Acme Renamed" }, 200, {
        origin: baseUrl,
        headers: sameSite,
      });
      expect(asRecord(ok.workspace).name).toBe("Acme Renamed");
    });

    test("workspace creation policy, invitation lifecycle, and atomic ownership transfer", async () => {
      const ownerKey = (
        await owner.createKey({ name: "Owner Scoped Key", role: "owner" })
      ).secretKey;
      await anon.go(
        "POST",
        "/api/v1/workspaces",
        403,
        { name: "API Key Workspace" },
        { token: ownerKey },
      );

      const invRes = await owner.post(
        `${WS}/invitations`,
        { email: adminEmail, role: "admin" },
        201,
      );
      const invUrl = String(invRes.inviteUrl);
      expect(invUrl.startsWith("/invite/okf_inv_")).toBe(true);
      const adminTok = invUrl.replace("/invite/", "");

      const insp = await anon.get(`/api/v1/auth/invitations/${adminTok}`);
      expect([
        insp.workspaceName,
        insp.role,
        insp.userExists,
        typeof insp.emailMasked,
      ]).toEqual(["Acme Renamed", "admin", false, "string"]);

      const acc = await authPost(
        `/invitations/${adminTok}/accept`,
        200,
        { name: "Workspace Admin", password: adminPwd },
        "10.0.0.2",
      );
      const au = asRecord(acc.json?.user);
      const am = asRecord(acc.json?.member);
      expect([au.email, au.systemRole, am.role]).toEqual([
        adminEmail,
        "user",
        "admin",
      ]);
      adminUserId = String(au.id);
      adminMemberId = String(am.id);
      adminCookie = extractSessionCookie(acc.headers);
      admin = createClient(baseUrl, { cookie: adminCookie, origin: baseUrl });

      await authPost(
        `/invitations/${adminTok}/accept`,
        409,
        { name: "Replay User", password: "ReplayPassword123!" },
        "10.0.0.2",
      );

      const teamWs = await admin.post(
        "/api/v1/workspaces",
        { name: "Admin Owned Team", slug: "admin-owned-team" },
        201,
      );
      const teamId = String(asRecord(teamWs.workspace).id);
      await owner.go("PATCH", `/api/v1/admin/users/${adminUserId}`, 409, {
        status: "disabled",
      });

      const edInv = await admin.post(
        `/api/v1/workspaces/${teamId}/invitations`,
        { email: editorEmail, role: "editor" },
        201,
      );
      const edTok = String(edInv.inviteUrl).replace("/invite/", "");
      const accEd = await authPost(
        `/invitations/${edTok}/accept`,
        200,
        { name: "Team Editor", password: editorPwd },
        "10.0.0.3",
      );
      editorUserId = String(asRecord(accEd.json?.user).id);
      const edMemId = String(asRecord(accEd.json?.member).id);
      editor = createClient(baseUrl, {
        cookie: extractSessionCookie(accEd.headers),
        origin: baseUrl,
      });

      const xfer = await admin.post(
        `/api/v1/workspaces/${teamId}/transfer-ownership`,
        { targetMemberId: edMemId, demoteSelfTo: "admin" },
      );
      const mems = recs(xfer.members);
      expect(mems.find((m) => m.userId === editorUserId)?.role).toBe("owner");
      expect(mems.find((m) => m.userId === adminUserId)?.role).toBe("admin");

      await admin.go("DELETE", `/api/v1/workspaces/${teamId}`, 403);
      const renamed = await editor.patch(`/api/v1/workspaces/${teamId}`, {
        name: "Editor Owned Team",
      });
      expect(asRecord(renamed.workspace).name).toBe("Editor Owned Team");
    });

    test("enforces anti-escalation and atomic last-owner protection", async () => {
      await admin.go("POST", `${WS}/members`, 403, {
        email: "rogue-owner@acme.test",
        role: "owner",
      });
      await admin.go("PATCH", `${WS}/members/${adminMemberId}`, 403, {
        role: "owner",
      });
      await admin.go("PATCH", `${WS}/members/${ownerMemberId}`, 403, {
        role: "viewer",
      });
      await admin.go("DELETE", `${WS}/members/${ownerMemberId}`, 403);
      await admin.go("POST", `${WS}/api-keys`, 403, {
        name: "Escalated Owner Key",
        role: "owner",
      });

      const scoped = (
        await admin.createKey({
          name: "Workspace Admin Only Key",
          role: "admin",
          scopes: ["workspace:admin"],
        })
      ).secretKey;
      await anon.go(
        "POST",
        `${WS}/api-keys`,
        403,
        {
          name: "Wider Scope Key",
          role: "admin",
          scopes: ["workspace:admin", "kb:write"],
        },
        { token: scoped },
      );

      await owner.go("PATCH", `${WS}/members/${ownerMemberId}`, 409, {
        role: "admin",
      });
      await owner.go("DELETE", `${WS}/members/${ownerMemberId}`, 409);
      await owner.go("PATCH", `/api/v1/admin/users/${ownerUserId}`, 409, {
        status: "disabled",
      });
    });

    test("enforces scoped API keys (role ∩ scopes + allowedKbIds) across REST, pre-SSE ask/chat, and Remote MCP", async () => {
      kbAId = await owner.createKb({
        name: "Alpha KB",
        slug: "alpha-kb",
        mode: "docs",
      });
      kbBId = await owner.createKb({
        name: "Beta Secret KB",
        slug: "beta-secret-kb",
        mode: "docs",
      });
      kbCId = await owner.createKb({
        name: "Gamma Disposable KB",
        slug: "gamma-kb",
        mode: "docs",
      });

      const pg = (
        title: string,
        description: string,
        tags: string[],
        body: string,
      ) =>
        okfPage(
          { title, description, type: "concept", okf_version: '"0.3"', tags },
          title,
          body,
        );
      await owner.putPage(
        kbAId,
        pagePath,
        pg(
          "Security Architecture",
          "Fine-grained RBAC and API key scopes",
          ["security", "rbac"],
          "## Token Scoping\n\nScoped API keys enforce the intersection of workspace role and explicit scopes alongside allowedKbIds.",
        ),
      );
      await owner.putPage(
        kbBId,
        pagePath,
        pg(
          "Beta Restricted Guide",
          "Confidential beta architecture",
          ["confidential"],
          "## Restricted Secrets\n\nThis content belongs strictly to Beta Secret KB.",
        ),
      );

      const { client: ro } = await keyClient({
        name: "Editor ReadOnly Alpha",
        role: "editor",
        scopes: ["kb:read"],
        allowedKbIds: [kbAId],
      });
      expect(
        recs((await ro.get(`${WS}/kbs`)).kbs).map((k) => String(k.id)),
      ).toEqual([kbAId]);
      await ro.go("GET", kb(kbAId), 200);
      await ro.go("GET", kb(kbBId), 403);
      await ro.go("POST", kb(kbAId, "/pages/verify"), 403, {
        path: pagePath,
        note: "Should be blocked by kb:read scope",
      });
      await ro.go("DELETE", kb(kbAId), 403);

      const sse = { headers: { Accept: "text/event-stream" } };
      const askDen = await ro.go(
        "POST",
        "/api/v1/ask",
        403,
        {
          kbId: kbBId,
          question: "What are the restricted secrets?",
          stream: true,
        },
        sse,
      );
      expect(askDen.headers.get("content-type")).toContain("application/json");
      const askOk = await ro.go(
        "POST",
        "/api/v1/ask",
        200,
        {
          kbId: kbAId,
          question: "How does token scoping work?",
          stream: true,
          mode: "fallback",
        },
        sse,
      );
      expect(askOk.headers.get("content-type")).toContain("text/event-stream");
      expect(askOk.text).toContain('"type":"done"');

      const chatDen = await ro.go("POST", "/api/v1/chat", 403, {
        kbId: kbBId,
        messages: [{ role: "user", content: "Tell me about beta secrets" }],
        mode: "fallback",
      });
      expect(chatDen.headers.get("content-type")).toContain("application/json");
      const chatOk = await ro.go("POST", "/api/v1/chat", 200, {
        kbId: kbAId,
        messages: [{ role: "user", content: "How does token scoping work?" }],
        mode: "fallback",
      });
      expect(chatOk.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");

      const mcpDen = await ro.mcp(
        "tools/call",
        { name: "kb_list_kbs", arguments: {} },
        `?kbId=${encodeURIComponent(kbBId)}`,
      );
      expect(mcpDen.status).toBe(403);
      const mcpKbs = recs(
        (
          await ro.mcpTool(
            "kb_list_kbs",
            {},
            `?kbId=${encodeURIComponent(kbAId)}`,
          )
        ).kbs,
      );
      expect(mcpKbs).toHaveLength(1);
      expect(mcpKbs[0]!.id).toBe(kbAId);

      const { client: wNoDel } = await keyClient({
        name: "Admin Write NoDelete Alpha",
        role: "admin",
        scopes: ["kb:read", "kb:write"],
        allowedKbIds: [kbAId],
      });
      await wNoDel.go("POST", kb(kbAId, "/pages/verify"), 200, {
        path: pagePath,
        note: "Verified with kb:write scope",
      });
      await wNoDel.go("POST", kb(kbBId, "/pages/verify"), 403, {
        path: pagePath,
        note: "Outside allowedKbIds",
      });
      await wNoDel.go("DELETE", kb(kbAId), 403);

      const { client: vBroad } = await keyClient({
        name: "Viewer Broad Scopes",
        role: "viewer",
        scopes: ["kb:read", "kb:write", "kb:admin"],
        allowedKbIds: [kbAId],
      });
      await vBroad.go("POST", kb(kbAId, "/pages/verify"), 403, {
        path: pagePath,
      });

      const delKey = await keyClient({
        name: "Admin Delete Gamma",
        role: "admin",
        scopes: ["kb:read", "kb:admin"],
        allowedKbIds: [kbCId],
      });
      await delKey.client.go("DELETE", kb(kbBId), 403);
      await delKey.client.go("DELETE", kb(kbCId), 200);

      const logs = recs((await owner.get(`${WS}/audit-logs?limit=50`)).logs);
      const checkLog = (
        fn: (e: Rec) => boolean,
        keys: string[],
        vals: unknown[],
      ) => {
        const e = logs.find(fn);
        expect(keys.map((k) => e?.[k])).toEqual(vals);
      };
      checkLog(
        (e) => e.action === "auth.setup",
        ["actorUserId", "actorEmail", "authType"],
        [ownerUserId, ownerEmail, "session"],
      );
      checkLog(
        (e) => e.action === "workspace.update",
        ["actorUserId", "actorEmail", "authType"],
        [ownerUserId, ownerEmail, "session"],
      );
      checkLog(
        (e) => e.action === "kb.delete" && e.resourceId === kbCId,
        ["actorKeyId", "actorUserId", "authType"],
        [delKey.id, ownerUserId, "api_key"],
      );
    });

    test("CLI session login, /auth/me, password change revoking other sessions, and /auth/logout", async () => {
      const login = () =>
        authPost(
          "/login",
          200,
          { email: adminEmail, password: adminPwd, clientType: "cli" },
          "10.0.0.4",
        );
      const l1 = await login();
      const tok1 = String(l1.json?.token);
      expect(tok1.startsWith("okf_ses_")).toBe(true);
      expect(l1.headers.getSetCookie()).toHaveLength(0);

      const tok2 = String((await login()).json?.token);
      expect(tok2.startsWith("okf_ses_")).toBe(true);
      expect(tok2).not.toBe(tok1);

      const me = await anon.get("/api/v1/auth/me", 200, { token: tok1 });
      expect([asRecord(me.principal).kind, asRecord(me.user).email]).toEqual([
        "session",
        adminEmail,
      ]);
      expect(recs(me.workspaces).find((w) => w.id === "ws-default")?.role).toBe(
        "admin",
      );

      const pwBody = {
        currentPassword: adminPwd,
        newPassword: "AdminPasswordRotated456!",
      };
      await anon.go("POST", "/api/v1/users/me/password", 200, pwBody, {
        token: tok1,
      });
      await anon.go("GET", "/api/v1/auth/me", 200, undefined, { token: tok1 });
      await anon.go("GET", "/api/v1/auth/me", 401, undefined, { token: tok2 });
      await anon.go("GET", "/api/v1/auth/me", 401, undefined, {
        cookie: adminCookie,
      });

      await anon.go("POST", "/api/v1/auth/logout", 200, undefined, {
        token: tok1,
      });
      await anon.go("GET", "/api/v1/auth/me", 401, undefined, { token: tok1 });
    });

    test("locks out login after 5 failed attempts with 429 and Retry-After", async () => {
      const attempt = (password: string, ip: string, code: number) =>
        authPost(
          "/login",
          code,
          { email: editorEmail, password, clientType: "cli" },
          ip,
        );
      for (let i = 1; i <= 4; i += 1)
        await attempt(`WrongPassword${i}!`, "10.0.0.99", 401);
      const r1 = await attempt("WrongPassword5!", "10.0.0.99", 429);
      const r2 = await attempt(editorPwd, "10.0.0.100", 429);
      expect(Number(r1.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(Number(r2.headers.get("retry-after"))).toBeGreaterThan(0);
    });
  },
);
