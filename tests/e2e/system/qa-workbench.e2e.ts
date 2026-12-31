import { afterAll, beforeAll, describe, expect, test } from "e2e";
import type { ServerRuntime } from "../../../apps/server/src/app.js";
import {
  type ApiClient,
  asArray,
  asRecord,
  createClient,
  evtData,
  parseUiStreamEvents,
  type Rec,
  recs,
  TestHarness,
} from "./helpers.js";

const DEV_KEY = "okf_dev_qa_workbench_e2e_key";
const WS = "/api/v1/workspaces/ws-default";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const sess = (id: string, sub = "") => `/api/v1/chat/sessions/${id}${sub}`;

const compiledMd = (
  title: string,
  desc: string,
  type: string,
  tags: string[],
  h: string,
  p: string,
) =>
  `---\ntitle: ${title}\ndescription: ${desc}\ntype: ${type}\nokf_version: "0.3"\ntags:\n${tags.map((t) => `  - ${t}`).join("\n")}\ngenerated:\n  by: okf-compiler\n  at: "2026-12-20T00:00:00.000Z"\n---\n\n# ${title}\n\n## ${h}\n\n${p}\n`;

describe(
  "Wave 3 Intelligent Q&A Workbench System E2E",
  { serial: true, platforms: ["system"] },
  () => {
    const harness = new TestHarness();
    let runtime!: ServerRuntime;
    let baseUrl = "",
      editorKey = "",
      codeKbId = "",
      docsKbId = "",
      docsSessionId = "",
      codeSessionId = "",
      docsTurn1AssistantId = "";
    let editor!: ApiClient, viewer!: ApiClient;

    const codeArchPage = "architecture/runtime-engine.md",
      codeApiPage = "api/retrieval-api.md";
    const docsSopPage = "guides/incident-response.md",
      docsPolicyPage = "policies/access-governance.md";
    const uniqueBodyPhrase = "quasar-cobalt-7749-escalation-beacon";
    const sendChat = (kbId: string, text: string, extra: Rec = {}) =>
      editor.chat({
        workspaceId: "ws-default",
        kbId,
        mode: "fallback",
        messages: [{ role: "user", parts: [{ type: "text", text }] }],
        ...extra,
      });

    beforeAll(async () => {
      const b = await harness.boot("okfkb-qa-workbench-e2e-", {
        NODE_ENV: "development",
        DEV_API_KEY: DEV_KEY,
      });
      runtime = b.runtime;
      baseUrl = b.baseUrl;
      const dev = createClient(baseUrl, { token: DEV_KEY });
      editorKey = (
        await dev.createKey({ name: "QA E2E Editor Key", role: "editor" })
      ).secretKey;
      editor = createClient(baseUrl, { token: editorKey });
      viewer = createClient(baseUrl, {
        token: (
          await dev.createKey({ name: "QA E2E Viewer Key", role: "viewer" })
        ).secretKey,
      });

      codeKbId = await editor.createKb({
        name: "Core Engine Codebase",
        slug: "core-engine-codebase",
        mode: "code",
        description: "Repository architecture and runtime APIs",
      });
      docsKbId = await editor.createKb({
        name: "Operations SOP Handbook",
        slug: "operations-sop-handbook",
        mode: "docs",
        description: "Incident response and access governance procedures",
      });

      await editor.putPage(
        codeKbId,
        codeArchPage,
        compiledMd(
          "Runtime Engine Architecture",
          "Execution scheduler and worker pipeline internals",
          "architecture",
          ["runtime", "scheduler"],
          "Scheduler Pipeline",
          "The runtime engine dispatches compile and retrieval tasks through `SchedulerPipeline.dispatch()` in `repo://packages/engine/src/scheduler.ts`.",
        ),
      );
      await editor.putPage(
        codeKbId,
        codeApiPage,
        compiledMd(
          "Retrieval HTTP API",
          "Search, read, and chat streaming contracts",
          "api",
          ["api", "retrieval"],
          "Section Search Endpoint",
          "`POST /api/v1/search` executes BM25 and exact section retrieval across authorized knowledge bases.",
        ),
      );
      await editor.putPage(
        docsKbId,
        docsSopPage,
        compiledMd(
          "Incident Response SOP",
          "P1 outage triage and escalation workflow",
          "guide",
          ["sop", "incident"],
          "Escalation Workflow",
          "When a P1 outage occurs, page the on-call SRE within 5 minutes, open an incident bridge, and publish status updates every 15 minutes.",
        ),
      );
      await editor.putPage(
        docsKbId,
        docsPolicyPage,
        compiledMd(
          "Access Governance Policy",
          "Role approval and audit retention rules",
          "policy",
          ["policy", "governance"],
          "Quarterly Review",
          "All workspace roles and scoped API keys undergo quarterly access review and revocation auditing.",
        ),
      );
    });

    afterAll(() => harness.cleanup());

    test("per-KB QA profile inference, dynamic starter questions, verified/drift counts, and qaConfig persistence & cache invalidation", async () => {
      const cp = await viewer.get(kb(codeKbId, "/qa-profile"));
      expect([cp.kbMode, cp.inferredProfile, cp.effectiveProfile]).toEqual([
        "code",
        "code",
        "code",
      ]);
      const cStarters = asArray(cp.starterQuestions).map(String);
      expect(cStarters.length).toBeGreaterThanOrEqual(3);
      expect(
        cStarters.some((q) => q.includes("Runtime Engine Architecture")),
      ).toBe(true);
      expect(cStarters.some((q) => q.includes("Mermaid"))).toBe(true);
      const cr = asRecord(cp.readiness);
      expect([
        cr.compiled,
        cr.pageCount,
        cr.verifiedPageCount,
        cr.driftIssueCount,
      ]).toEqual([true, 2, 0, 0]);

      const dp = await viewer.get(kb(docsKbId, "/qa-profile"));
      expect([dp.kbMode, dp.inferredProfile, dp.effectiveProfile]).toEqual([
        "docs",
        "docs",
        "docs",
      ]);
      const dStarters = asArray(dp.starterQuestions).map(String);
      expect(dStarters.length).toBeGreaterThanOrEqual(3);
      expect(dStarters.some((q) => q.includes("Incident Response SOP"))).toBe(
        true,
      );
      const dr = asRecord(dp.readiness);
      expect([
        dr.compiled,
        dr.pageCount,
        dr.verifiedPageCount,
        dr.driftIssueCount,
      ]).toEqual([true, 2, 0, 0]);

      await editor.post(kb(docsKbId, "/pages/verify"), {
        path: docsSopPage,
        note: "Verified by SRE lead for Wave 3 E2E",
      });
      const srcId = await editor.uploadSource(
        docsKbId,
        "access-policy-v1.md",
        "# Access Policy\nQuarterly access reviews are mandatory.",
      );
      await editor.post(kb(docsKbId, "/pages/claims"), {
        path: docsPolicyPage,
        operations: [
          {
            op: "add",
            statement: "Quarterly access reviews are mandatory.",
            evidence: [{ resource: `doc://${srcId}` }],
          },
        ],
      });
      await editor.del(kb(docsKbId, `/sources/${srcId}`));

      const dAfter = asRecord(
        (await viewer.get(kb(docsKbId, "/qa-profile"))).readiness,
      );
      expect(dAfter.verifiedPageCount).toBe(1);
      expect(Number(dAfter.driftIssueCount)).toBeGreaterThanOrEqual(1);

      await viewer.go("PATCH", kb(docsKbId), 403, {
        qaConfig: { welcomeTitle: "Unauthorized override" },
      });
      const patched = await editor.patch(kb(docsKbId), {
        qaConfig: {
          profileMode: "code",
          welcomeTitle: "Custom Ops Workbench",
          welcomeSubtitle: "Grounded incident response assistant",
          pinnedQuestions: ["How do we escalate a P1 outage?"],
          autoStarterQuestions: false,
          defaultStrictCitation: true,
          answerTemplate: "## Conclusion\n## Steps",
          customInstructions: "Always reference the exact SOP heading.",
        },
      });
      const cfg = asRecord(asRecord(patched.kb).qaConfig);
      expect([
        cfg.profileMode,
        cfg.welcomeTitle,
        cfg.defaultStrictCitation,
      ]).toEqual(["code", "Custom Ops Workbench", true]);

      const over = await viewer.get(kb(docsKbId, "/qa-profile"));
      expect(over.inferredProfile).toBe("docs");
      expect(over.effectiveProfile).toBe("code");
      expect(over.welcomeTitle).toBe("Custom Ops Workbench");
      expect(over.welcomeSubtitle).toBe("Grounded incident response assistant");
      expect(asArray(over.starterQuestions)).toEqual([
        "How do we escalate a P1 outage?",
      ]);
      expect(asRecord(over.qaConfig).customInstructions).toBe(
        "Always reference the exact SOP heading.",
      );

      await editor.patch(kb(docsKbId), {
        qaConfig: {
          profileMode: "auto",
          autoStarterQuestions: true,
          defaultStrictCitation: false,
        },
      });
      expect(
        (await viewer.get(kb(docsKbId, "/qa-profile"))).effectiveProfile,
      ).toBe("docs");
    });

    test("streaming POST /api/v1/chat auto-creates session, streams UIMessage parts with verified vs generated trustStatus, persists messages, and handles AbortSignal gracefully", async () => {
      const dc = await sendChat(
        docsKbId,
        "How does the incident response escalation workflow handle a P1 outage?",
      );
      expect(dc.status).toBe(200);
      expect(dc.headers.get("content-type")).toContain("text/event-stream");
      expect(dc.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");

      const sData = evtData(dc.events, "data-session");
      docsSessionId = String(sData.sessionId);
      docsTurn1AssistantId = String(sData.assistantMessageId);
      expect(docsSessionId.startsWith("cs_")).toBe(true);
      expect(String(sData.userMessageId).startsWith("cm_")).toBe(true);
      expect(docsTurn1AssistantId.startsWith("cm_")).toBe(true);
      expect(sData.parentMessageId).toBeNull();

      const pData = evtData(dc.events, "data-profile"),
        badges = recs(pData.kbBadges);
      expect(pData.profile).toBe("docs");
      expect(badges).toHaveLength(1);
      expect([badges[0]?.id, badges[0]?.mode]).toEqual([docsKbId, "docs"]);

      expect(
        typeof asRecord(
          dc.events.find((e) => e.type === "tool-output-available")?.output,
        ).summary,
      ).toBe("string");
      expect(
        dc.events.filter((e) => e.type === "text-delta").length,
      ).toBeGreaterThan(0);

      const vCit = recs(evtData(dc.events, "data-citations").citations).find(
        (c) => c.page === docsSopPage,
      );
      expect([vCit?.index, vCit?.kbId, vCit?.trustStatus]).toEqual([
        1,
        docsKbId,
        "verified",
      ]);
      expect(typeof vCit?.verifiedAt).toBe("string");

      const meta = evtData(dc.events, "data-meta");
      expect([meta.mode, typeof meta.latencyMs, meta.aborted]).toEqual([
        "extractive-fallback",
        "number",
        false,
      ]);
      expect(dc.events.some((e) => e.type === "finish")).toBe(true);

      const det = await viewer.get(sess(docsSessionId)),
        ps = asRecord(det.session),
        pm = recs(det.messages);
      expect([ps.id, ps.messageCount, ps.activeProfile]).toEqual([
        docsSessionId,
        2,
        "docs",
      ]);
      expect(pm).toHaveLength(2);
      expect(pm[0]?.role).toBe("user");
      expect(pm[1]?.role).toBe("assistant");
      expect(pm[1]?.id).toBe(docsTurn1AssistantId);
      expect(pm[1]?.parentMessageId).toBe(pm[0]?.id);
      expect(pm[1]?.aborted).toBe(false);
      expect(
        recs(pm[1]?.citations).find((c) => c.page === docsSopPage)?.trustStatus,
      ).toBe("verified");

      const cc = await sendChat(
        codeKbId,
        "Explain SchedulerPipeline in Runtime Engine Architecture",
      );
      expect(cc.status).toBe(200);
      codeSessionId = String(evtData(cc.events, "data-session").sessionId);
      expect(evtData(cc.events, "data-profile").profile).toBe("code");
      const gCit = recs(evtData(cc.events, "data-citations").citations).find(
        (c) => c.page === codeArchPage,
      );
      expect([gCit?.trustStatus, gCit?.kbMode]).toEqual(["generated", "code"]);

      const ac = new AbortController();
      const abResp = await runtime.app.fetch(
        new Request(`${baseUrl}/api/v1/chat`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${editorKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            workspaceId: "ws-default",
            kbId: docsKbId,
            mode: "fallback",
            messages: [
              {
                role: "user",
                parts: [
                  {
                    type: "text",
                    text: "Summarize the incident response escalation workflow",
                  },
                ],
              },
            ],
          }),
          signal: ac.signal,
        }),
      );
      expect(abResp.status).toBe(200);
      const reader = abResp.body!.getReader(),
        dec = new TextDecoder();
      let abId = "",
        sawFinish = false,
        buf = "";
      while (!abId) {
        const ch = await reader.read();
        if (ch.done) break;
        buf += dec.decode(ch.value, { stream: true });
        const evts = parseUiStreamEvents(buf),
          sEvt = evts.find((e) => e.type === "data-session");
        if (sEvt) {
          abId = String(asRecord(sEvt.data).sessionId);
          sawFinish = evts.some((e) => e.type === "finish");
          ac.abort("client-stop-mid-stream");
          break;
        }
      }
      expect(abId.startsWith("cs_")).toBe(true);
      await reader.cancel().catch(() => undefined);
      await Bun.sleep(50);

      await createClient(baseUrl).go("GET", "/health/ready", 200);
      const abMsgs = recs((await editor.get(sess(abId))).messages);
      expect(abMsgs.length).toBeGreaterThanOrEqual(2);
      expect(sawFinish).toBe(false);
      expect(abMsgs.find((m) => m.role === "assistant")?.aborted).toBe(true);
      await editor.del(sess(abId));
    });

    test("multi-turn branching, session search by title & message body, kbId filter, pinned sorting, rename, legacy import, and cascade DELETE", async () => {
      const t2 = await sendChat(
        docsKbId,
        `Follow-up check regarding ${uniqueBodyPhrase} and incident updates`,
        { sessionId: docsSessionId },
      );
      expect(t2.status).toBe(200);
      const t2d = evtData(t2.events, "data-session"),
        t2Uid = String(t2d.userMessageId);
      expect([t2d.sessionId, t2d.parentMessageId]).toEqual([
        docsSessionId,
        docsTurn1AssistantId,
      ]);

      const br = await sendChat(
        docsKbId,
        "Alternate branch: how often should status updates be posted?",
        { sessionId: docsSessionId, parentMessageId: docsTurn1AssistantId },
      );
      expect(br.status).toBe(200);
      const brd = evtData(br.events, "data-session"),
        brUid = String(brd.userMessageId);
      expect(brd.parentMessageId).toBe(docsTurn1AssistantId);
      expect(brUid).not.toBe(t2Uid);

      await editor.go("POST", "/api/v1/chat", 400, {
        workspaceId: "ws-default",
        sessionId: docsSessionId,
        parentMessageId: "cm_nonexistent_parent",
        kbId: docsKbId,
        mode: "fallback",
        messages: [{ role: "user", content: "Invalid branch parent" }],
      });
      expect(
        recs((await viewer.get(sess(docsSessionId))).messages)
          .filter(
            (m) =>
              m.parentMessageId === docsTurn1AssistantId && m.role === "user",
          )
          .map((m) => String(m.id))
          .sort(),
      ).toEqual([t2Uid, brUid].sort());

      const patchSess = async (id: string, body: Rec) =>
        asRecord((await editor.patch(sess(id), body)).session);
      expect(
        (
          await patchSess(docsSessionId, {
            title: "P1 Incident Escalation Runbook",
          })
        ).title,
      ).toBe("P1 Incident Escalation Runbook");
      expect((await patchSess(codeSessionId, { pinned: true })).pinned).toBe(
        true,
      );

      const listed = recs((await viewer.get(`${WS}/chat/sessions`)).sessions);
      expect(listed.length).toBeGreaterThanOrEqual(2);
      expect([listed[0]?.id, listed[0]?.pinned]).toEqual([codeSessionId, true]);

      const findIds = async (qs: string) =>
        recs((await viewer.get(`${WS}/chat/sessions?${qs}`)).sessions).map(
          (s) => String(s.id),
        );
      expect(await findIds(`kbId=${encodeURIComponent(codeKbId)}`)).toEqual([
        codeSessionId,
      ]);
      expect(await findIds("q=Escalation%20Runbook")).toEqual([docsSessionId]);
      expect(
        await findIds(`q=${encodeURIComponent(uniqueBodyPhrase)}`),
      ).toEqual([docsSessionId]);

      const legId = "cs_legacy_import_e2e_01";
      const legAsst = "cm_legacy_import_a_01";
      const imp = {
        sessions: [
          {
            id: legId,
            title: "Imported Legacy Ops Thread",
            kbIds: [docsKbId],
            pinned: false,
            messages: [
              {
                id: "cm_legacy_import_u_01",
                role: "user",
                content: "Legacy question about P1 response",
              },
              {
                id: legAsst,
                role: "assistant",
                content: "Legacy grounded response referencing incident SOP.",
              },
            ],
          },
        ],
      };
      const i1 = await editor.post(`${WS}/chat/sessions/import`, imp, 201);
      const i2 = await editor.post(`${WS}/chat/sessions/import`, imp, 201);
      expect([
        i1.importedCount,
        i1.skippedCount,
        i2.importedCount,
        i2.skippedCount,
      ]).toEqual([1, 0, 0, 1]);

      await viewer.post(
        `/api/v1/chat/messages/${legAsst}/feedback`,
        { rating: "up", targetKbId: docsKbId, targetPage: docsSopPage },
        201,
      );
      expect((await editor.del(sess(legId))).deleted).toBe(true);
      await editor.go("GET", sess(legId), 404);
      expect(await runtime.db.listChatMessages(legId)).toHaveLength(0);
      expect(await runtime.db.listChatFeedbackBySession(legId)).toHaveLength(0);
    });

    test("share link lifecycle: editor+ enforcement, read-only snapshot without leaking actorKeyId, and revoke", async () => {
      const shareUrl = sess(docsSessionId, "/share");
      await viewer.go("POST", shareUrl, 403, { expiresInHours: 24 });
      const sh = await editor.post(shareUrl, { expiresInHours: 24 }, 201);
      const tok = String(sh.shareToken);
      expect(tok.startsWith("okf_shr_")).toBe(true);
      expect(typeof sh.shareExpiresAt).toBe("string");

      const pubUrl = `/api/v1/chat/shared/${encodeURIComponent(tok)}`;
      const snap = await viewer.get(pubUrl);
      const s = asRecord(snap.session);
      expect([s.id, s.title, "actorKeyId" in s, "actorUserId" in s]).toEqual([
        docsSessionId,
        "P1 Incident Escalation Runbook",
        false,
        false,
      ]);
      expect([s.actorKeyId, s.actorUserId]).toEqual([undefined, undefined]);
      expect(asArray(snap.messages).length).toBeGreaterThanOrEqual(4);

      await viewer.go("DELETE", shareUrl, 403);
      expect((await editor.del(shareUrl)).revoked).toBe(true);
      await viewer.go("GET", pubUrl, 404);
    });

    test("feedback and KB governance loop: down feedback with tags/target page, KB feedback list, and triaged -> resolved lifecycle", async () => {
      const fbRes = await viewer.post(
        `/api/v1/chat/messages/${docsTurn1AssistantId}/feedback`,
        {
          rating: "down",
          tags: ["content_stale", "citation_inaccurate"],
          comment: "Escalation SLA should reflect updated Q4 paging window",
          targetKbId: docsKbId,
          targetPage: docsSopPage,
        },
        201,
      );
      const fb = asRecord(fbRes.feedback);
      const fbId = String(fb.id);
      expect(fbId.startsWith("cfb_")).toBe(true);
      expect([
        fb.rating,
        fb.targetKbId,
        fb.targetPage,
        fb.governanceStatus,
      ]).toEqual(["down", docsKbId, docsSopPage, "open"]);
      expect(asArray(fb.tags)).toEqual([
        "content_stale",
        "citation_inaccurate",
      ]);

      const rated = recs((await viewer.get(sess(docsSessionId))).messages).find(
        (m) => m.id === docsTurn1AssistantId,
      );
      expect([
        asRecord(rated?.feedback).id,
        asRecord(rated?.feedback).rating,
      ]).toEqual([fbId, "down"]);

      const hasFb = async (qs: string) =>
        recs((await editor.get(kb(docsKbId, `/feedback?${qs}`))).feedback).some(
          (i) => i.id === fbId,
        );
      const setFb = async (body: Rec) =>
        asRecord(
          (await editor.patch(kb(docsKbId, `/feedback/${fbId}`), body))
            .feedback,
        );
      await viewer.go("GET", kb(docsKbId, "/feedback"), 403);
      expect(await hasFb("status=open&rating=down")).toBe(true);
      await viewer.go("PATCH", kb(docsKbId, `/feedback/${fbId}`), 403, {
        governanceStatus: "triaged",
      });

      const tri = await setFb({
        governanceStatus: "triaged",
        comment: "Assigned to SRE documentation owner",
      });
      expect([tri.governanceStatus, tri.comment]).toEqual([
        "triaged",
        "Assigned to SRE documentation owner",
      ]);
      expect(await hasFb("status=triaged")).toBe(true);

      const res = await setFb({
        governanceStatus: "resolved",
        comment: "Updated SOP escalation section and re-verified page",
      });
      expect(res.governanceStatus).toBe("resolved");
      expect(await hasFb("status=resolved")).toBe(true);
    });

    test("a scoped key only lists permitted conversations, resumes their library, and gets no unrelated citations for a miss", async () => {
      const sessions = WS + "/chat/sessions";
      const key = await createClient(baseUrl, { token: DEV_KEY }).createKey({
        name: "Single handbook",
        role: "viewer",
        allowedKbIds: [docsKbId],
      });
      const limited = createClient(baseUrl, { token: key.secretKey });
      const title = "Library scope check";
      const selected = asRecord(
        (await limited.post(sessions, { title }, 201)).session,
      );
      expect(selected.kbIds).toEqual([docsKbId]);
      await editor.post(sessions, { title, kbIds: [codeKbId] }, 201);
      const all = asRecord(
        (await editor.post(sessions, { title }, 201)).session,
      );
      await limited.get(sess(String(all.id)), 403);
      const list = await limited.get(
        sessions + "?pageSize=1&q=" + encodeURIComponent(title),
      );
      expect(asRecord(list.pagination).total).toBe(1);
      expect(recs(list.sessions)[0]?.id).toBe(selected.id);
      const query = "ZBWQVV654812";
      const chat = await viewer.chat({
        workspaceId: "ws-default",
        sessionId: selected.id,
        mode: "fallback",
        messages: [{ role: "user", content: query }],
      });
      expect(chat.status).toBe(200);
      expect(
        recs(evtData(chat.events, "data-profile").kbBadges).map((k) => k.id),
      ).toEqual([docsKbId]);
      expect(evtData(chat.events, "data-citations").citations).toEqual([]);
      const context = await limited.mcpTool("kb_context", {
        kbId: docsKbId,
        query,
      });
      expect(context.matchedPages).toEqual([]);
      expect(context.citations).toEqual([]);
      expect(asArray(context.warnings).length).toBeGreaterThan(0);
    });

    test("an explicit knowledge request reaches the target team, with the reply visible to its submitter and no automatic publication", async () => {
      const path = kb(docsKbId, "/requests");
      const question = "Who reviews exception requests for third-party access?";
      const submitted = await viewer.mcpTool(
        "kb_request_knowledge",
        { question },
        "?profile=agent&kbId=" + docsKbId,
      );
      const request = asRecord(submitted.request);
      expect(request.answer).toBeNull();
      const activity = kb(docsKbId, "/activity");
      expect((await editor.get(activity)).openRequestCount).toBe(1);
      expect((await viewer.get(activity)).openRequestCount).toBe(0);
      const links = await viewer.get(kb(docsKbId, "/graph?view=links"));
      expect(Object.keys(asRecord(asArray(links.nodes)[0])).sort()).toEqual([
        "backlinks",
        "id",
        "links",
        "title",
      ]);
      expect(
        (await viewer.get(kb(docsKbId, "/claims?view=issues"))).pages,
      ).toBeUndefined();
      expect((await editor.get(path)).items).toEqual([]);
      await viewer.get(path + "?scope=team", 403);
      const queue = await editor.get(
        path + "?scope=team&status=open&q=third-party",
      );
      expect(recs(queue.items).map((r) => r.id)).toEqual([request.id]);
      const reply = path + "/" + request.id + "/reply";
      const answer = {
        answer: "The designated access reviewer.",
        sourcePage: docsSopPage,
      };
      await viewer.post(reply, answer, 403);
      await editor.post(
        reply,
        { ...answer, sourcePage: "guides/missing.md" },
        400,
      );
      await editor.post(reply, answer);
      await editor.post(reply, answer, 409);
      const stats = async (c: ApiClient) =>
        asRecord(
          recs((await c.get(WS + "/overview")).kbs).find(
            (k) => k.id === docsKbId,
          )?.stats,
        );
      expect(await stats(viewer)).toMatchObject({
        myRequestCount: 1,
        myAnsweredCount: 1,
      });
      expect(await stats(editor)).toMatchObject({
        openRequestCount: 0,
        myRequestCount: 0,
        myAnsweredCount: 0,
      });
      const received = await viewer.mcpTool(
        "kb_list_requests",
        { kbId: docsKbId, status: "answered" },
        "?profile=agent",
      );
      expect(asRecord(asArray(received.items)[0])).toMatchObject(answer);
      expect(
        (await editor.get(path + "?scope=team&status=open")).items,
      ).toEqual([]);
      expect(
        (await viewer.get(kb(docsKbId, "/faqs?q=third-party"))).items,
      ).toEqual([]);
    });
  },
);
