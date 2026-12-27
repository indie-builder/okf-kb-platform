import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createServerRuntime,
  type ServerRuntime,
} from "../../apps/server/src/app.js";
import { loadConfig } from "../../apps/server/src/config.js";

const DEV_API_KEY = "okf_dev_qa_workbench_e2e_key";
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

async function apiRequest(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    apiKey?: string;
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
  const key = options.apiKey ?? DEV_API_KEY;
  if (key) {
    headers.Authorization = `Bearer ${key}`;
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

function parseUiStreamEvents(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const rawLine of sseText.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    if (payload.startsWith("{")) {
      events.push(JSON.parse(payload) as Record<string, unknown>);
    }
  }
  return events;
}

describe("Wave 3 Intelligent Q&A Workbench System E2E", () => {
  let runtime: ServerRuntime | null = null;
  let httpServer: ReturnType<typeof Bun.serve> | null = null;
  let baseUrl = "";

  let editorKey = "";
  let viewerKey = "";

  let codeKbId = "";
  let docsKbId = "";

  let docsSessionId = "";
  let codeSessionId = "";
  let docsTurn1AssistantId = "";

  const codeArchPage = "architecture/runtime-engine.md";
  const codeApiPage = "api/retrieval-api.md";
  const docsSopPage = "guides/incident-response.md";
  const docsPolicyPage = "policies/access-governance.md";
  const uniqueBodyPhrase = "quasar-cobalt-7749-escalation-beacon";

  beforeAll(async () => {
    const dataDir = createTempDir("okfkb-qa-workbench-e2e-");
    const config = loadConfig({
      NODE_ENV: "development",
      AUTH_REQUIRED: "true",
      STORAGE_MODE: "sqlite",
      SERVER_ROLE: "api",
      DATA_DIR: dataDir,
      DEV_API_KEY,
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

    const editorKeyRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        body: { name: "QA E2E Editor Key", role: "editor" },
      },
    );
    expect(editorKeyRes.status).toBe(201);
    editorKey = String(editorKeyRes.json?.secretKey);

    const viewerKeyRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/api-keys",
      {
        method: "POST",
        body: { name: "QA E2E Viewer Key", role: "viewer" },
      },
    );
    expect(viewerKeyRes.status).toBe(201);
    viewerKey = String(viewerKeyRes.json?.secretKey);

    const codeKbRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        apiKey: editorKey,
        body: {
          name: "Core Engine Codebase",
          slug: "core-engine-codebase",
          mode: "code",
          description: "Repository architecture and runtime APIs",
        },
      },
    );
    expect(codeKbRes.status).toBe(201);
    codeKbId = String(asRecord(codeKbRes.json?.kb).id);

    const docsKbRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/kbs",
      {
        method: "POST",
        apiKey: editorKey,
        body: {
          name: "Operations SOP Handbook",
          slug: "operations-sop-handbook",
          mode: "docs",
          description: "Incident response and access governance procedures",
        },
      },
    );
    expect(docsKbRes.status).toBe(201);
    docsKbId = String(asRecord(docsKbRes.json?.kb).id);

    const codeArchUpsert = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${codeKbId}/pages/content`,
      {
        method: "PUT",
        apiKey: editorKey,
        body: {
          path: codeArchPage,
          markdown: `---
title: Runtime Engine Architecture
description: Execution scheduler and worker pipeline internals
type: architecture
okf_version: "0.3"
tags:
  - runtime
  - scheduler
generated:
  by: okf-compiler
  at: "2026-12-20T00:00:00.000Z"
---

# Runtime Engine Architecture

## Scheduler Pipeline

The runtime engine dispatches compile and retrieval tasks through \`SchedulerPipeline.dispatch()\` in \`repo://packages/engine/src/scheduler.ts\`.
`,
        },
      },
    );
    expect(codeArchUpsert.status).toBe(200);

    const codeApiUpsert = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${codeKbId}/pages/content`,
      {
        method: "PUT",
        apiKey: editorKey,
        body: {
          path: codeApiPage,
          markdown: `---
title: Retrieval HTTP API
description: Search, read, and chat streaming contracts
type: api
okf_version: "0.3"
tags:
  - api
  - retrieval
generated:
  by: okf-compiler
  at: "2026-12-20T00:00:00.000Z"
---

# Retrieval HTTP API

## Section Search Endpoint

\`POST /api/v1/search\` executes BM25 and exact section retrieval across authorized knowledge bases.
`,
        },
      },
    );
    expect(codeApiUpsert.status).toBe(200);

    const docsSopUpsert = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/pages/content`,
      {
        method: "PUT",
        apiKey: editorKey,
        body: {
          path: docsSopPage,
          markdown: `---
title: Incident Response SOP
description: P1 outage triage and escalation workflow
type: guide
okf_version: "0.3"
tags:
  - sop
  - incident
generated:
  by: okf-compiler
  at: "2026-12-20T00:00:00.000Z"
---

# Incident Response SOP

## Escalation Workflow

When a P1 outage occurs, page the on-call SRE within 5 minutes, open an incident bridge, and publish status updates every 15 minutes.
`,
        },
      },
    );
    expect(docsSopUpsert.status).toBe(200);

    const docsPolicyUpsert = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/pages/content`,
      {
        method: "PUT",
        apiKey: editorKey,
        body: {
          path: docsPolicyPage,
          markdown: `---
title: Access Governance Policy
description: Role approval and audit retention rules
type: policy
okf_version: "0.3"
tags:
  - policy
  - governance
generated:
  by: okf-compiler
  at: "2026-12-20T00:00:00.000Z"
---

# Access Governance Policy

## Quarterly Review

All workspace roles and scoped API keys undergo quarterly access review and revocation auditing.
`,
        },
      },
    );
    expect(docsPolicyUpsert.status).toBe(200);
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

  test("per-KB QA profile inference, dynamic starter questions, verified/drift counts, and qaConfig persistence & cache invalidation", async () => {
    const codeProfileRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${codeKbId}/qa-profile`,
      { apiKey: viewerKey },
    );
    expect(codeProfileRes.status).toBe(200);
    expect(codeProfileRes.json?.kbMode).toBe("code");
    expect(codeProfileRes.json?.inferredProfile).toBe("code");
    expect(codeProfileRes.json?.effectiveProfile).toBe("code");
    const codeStarters = asArray(codeProfileRes.json?.starterQuestions).map(
      String,
    );
    expect(codeStarters.length).toBeGreaterThanOrEqual(3);
    expect(
      codeStarters.some((q) => q.includes("Runtime Engine Architecture")),
    ).toBe(true);
    expect(codeStarters.some((q) => q.includes("Mermaid"))).toBe(true);
    const codeReadiness = asRecord(codeProfileRes.json?.readiness);
    expect(codeReadiness.compiled).toBe(true);
    expect(codeReadiness.pageCount).toBe(2);
    expect(codeReadiness.verifiedPageCount).toBe(0);
    expect(codeReadiness.driftIssueCount).toBe(0);

    const docsProfileInitial = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/qa-profile`,
      { apiKey: viewerKey },
    );
    expect(docsProfileInitial.status).toBe(200);
    expect(docsProfileInitial.json?.kbMode).toBe("docs");
    expect(docsProfileInitial.json?.inferredProfile).toBe("docs");
    expect(docsProfileInitial.json?.effectiveProfile).toBe("docs");
    const docsStarters = asArray(docsProfileInitial.json?.starterQuestions).map(
      String,
    );
    expect(docsStarters.length).toBeGreaterThanOrEqual(3);
    expect(docsStarters.some((q) => q.includes("Incident Response SOP"))).toBe(
      true,
    );
    const docsReadinessBefore = asRecord(docsProfileInitial.json?.readiness);
    expect(docsReadinessBefore.compiled).toBe(true);
    expect(docsReadinessBefore.pageCount).toBe(2);
    expect(docsReadinessBefore.verifiedPageCount).toBe(0);
    expect(docsReadinessBefore.driftIssueCount).toBe(0);

    const verifySopRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/pages/verify`,
      {
        method: "POST",
        apiKey: editorKey,
        body: {
          path: docsSopPage,
          note: "Verified by SRE lead for Wave 3 E2E",
        },
      },
    );
    expect(verifySopRes.status).toBe(200);

    const policySourceRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/sources`,
      {
        method: "POST",
        apiKey: editorKey,
        body: {
          type: "upload",
          name: "access-policy-v1.md",
          filename: "access-policy-v1.md",
          content: "# Access Policy\nQuarterly access reviews are mandatory.",
        },
      },
    );
    expect(policySourceRes.status).toBe(201);
    const policySourceId = String(asRecord(policySourceRes.json?.source).id);

    const addClaimRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/pages/claims`,
      {
        method: "POST",
        apiKey: editorKey,
        body: {
          path: docsPolicyPage,
          operations: [
            {
              op: "add",
              statement: "Quarterly access reviews are mandatory.",
              evidence: [{ resource: `doc://${policySourceId}` }],
            },
          ],
        },
      },
    );
    expect(addClaimRes.status).toBe(200);

    const deletePolicySourceRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/sources/${policySourceId}`,
      {
        method: "DELETE",
        apiKey: editorKey,
      },
    );
    expect(deletePolicySourceRes.status).toBe(200);

    const docsProfileAfterGov = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/qa-profile`,
      { apiKey: viewerKey },
    );
    expect(docsProfileAfterGov.status).toBe(200);
    const docsReadinessAfter = asRecord(docsProfileAfterGov.json?.readiness);
    expect(docsReadinessAfter.verifiedPageCount).toBe(1);
    expect(Number(docsReadinessAfter.driftIssueCount)).toBeGreaterThanOrEqual(
      1,
    );

    const viewerPatchRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}`,
      {
        method: "PATCH",
        apiKey: viewerKey,
        body: {
          qaConfig: { welcomeTitle: "Unauthorized override" },
        },
      },
    );
    expect(viewerPatchRes.status).toBe(403);

    const patchConfigRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: {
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
        },
      },
    );
    expect(patchConfigRes.status).toBe(200);
    const persistedQaConfig = asRecord(
      asRecord(patchConfigRes.json?.kb).qaConfig,
    );
    expect(persistedQaConfig.profileMode).toBe("code");
    expect(persistedQaConfig.welcomeTitle).toBe("Custom Ops Workbench");
    expect(persistedQaConfig.defaultStrictCitation).toBe(true);

    const docsProfileOverridden = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/qa-profile`,
      { apiKey: viewerKey },
    );
    expect(docsProfileOverridden.status).toBe(200);
    expect(docsProfileOverridden.json?.inferredProfile).toBe("docs");
    expect(docsProfileOverridden.json?.effectiveProfile).toBe("code");
    expect(docsProfileOverridden.json?.welcomeTitle).toBe(
      "Custom Ops Workbench",
    );
    expect(docsProfileOverridden.json?.welcomeSubtitle).toBe(
      "Grounded incident response assistant",
    );
    expect(asArray(docsProfileOverridden.json?.starterQuestions)).toEqual([
      "How do we escalate a P1 outage?",
    ]);
    expect(
      asRecord(docsProfileOverridden.json?.qaConfig).customInstructions,
    ).toBe("Always reference the exact SOP heading.");

    const resetConfigRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: {
          qaConfig: {
            profileMode: "auto",
            autoStarterQuestions: true,
            defaultStrictCitation: false,
          },
        },
      },
    );
    expect(resetConfigRes.status).toBe(200);

    const docsProfileReset = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/qa-profile`,
      { apiKey: viewerKey },
    );
    expect(docsProfileReset.status).toBe(200);
    expect(docsProfileReset.json?.effectiveProfile).toBe("docs");
  });

  test("streaming POST /api/v1/chat auto-creates session, streams UIMessage parts with verified vs generated trustStatus, persists messages, and handles AbortSignal gracefully", async () => {
    const docsChatRes = await fetch(`${baseUrl}/api/v1/chat`, {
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
                text: "How does the incident response escalation workflow handle a P1 outage?",
              },
            ],
          },
        ],
      }),
    });
    expect(docsChatRes.status).toBe(200);
    expect(docsChatRes.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(docsChatRes.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");

    const docsSseText = await docsChatRes.text();
    const docsEvents = parseUiStreamEvents(docsSseText);

    const sessionEvent = docsEvents.find((e) => e.type === "data-session");
    expect(sessionEvent).toBeDefined();
    const sessionData = asRecord(sessionEvent?.data);
    docsSessionId = String(sessionData.sessionId);
    docsTurn1AssistantId = String(sessionData.assistantMessageId);
    expect(docsSessionId.startsWith("cs_")).toBe(true);
    expect(String(sessionData.userMessageId).startsWith("cm_")).toBe(true);
    expect(docsTurn1AssistantId.startsWith("cm_")).toBe(true);
    expect(sessionData.parentMessageId).toBeNull();

    const profileEvent = docsEvents.find((e) => e.type === "data-profile");
    expect(profileEvent).toBeDefined();
    const profileData = asRecord(profileEvent?.data);
    expect(profileData.profile).toBe("docs");
    const kbBadges = asArray(profileData.kbBadges).map(asRecord);
    expect(kbBadges).toHaveLength(1);
    expect(kbBadges[0]?.id).toBe(docsKbId);
    expect(kbBadges[0]?.mode).toBe("docs");

    const toolOutputEvent = docsEvents.find(
      (e) => e.type === "tool-output-available",
    );
    expect(toolOutputEvent).toBeDefined();
    expect(typeof asRecord(toolOutputEvent?.output).summary).toBe("string");

    const textDeltas = docsEvents.filter((e) => e.type === "text-delta");
    expect(textDeltas.length).toBeGreaterThan(0);

    const citationsEvent = docsEvents.find((e) => e.type === "data-citations");
    expect(citationsEvent).toBeDefined();
    const docsCitations = asArray(asRecord(citationsEvent?.data).citations).map(
      asRecord,
    );
    expect(docsCitations.length).toBeGreaterThan(0);
    const verifiedCitation = docsCitations.find((c) => c.page === docsSopPage);
    expect(verifiedCitation).toBeDefined();
    expect(verifiedCitation?.index).toBe(1);
    expect(verifiedCitation?.kbId).toBe(docsKbId);
    expect(verifiedCitation?.trustStatus).toBe("verified");
    expect(typeof verifiedCitation?.verifiedAt).toBe("string");

    const metaEvent = docsEvents.find((e) => e.type === "data-meta");
    expect(metaEvent).toBeDefined();
    const metaData = asRecord(metaEvent?.data);
    expect(metaData.mode).toBe("extractive-fallback");
    expect(typeof metaData.latencyMs).toBe("number");
    expect(metaData.aborted).toBe(false);

    expect(docsEvents.some((e) => e.type === "finish")).toBe(true);

    const detailRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}`,
      { apiKey: viewerKey },
    );
    expect(detailRes.status).toBe(200);
    const persistedSession = asRecord(detailRes.json?.session);
    expect(persistedSession.id).toBe(docsSessionId);
    expect(persistedSession.messageCount).toBe(2);
    expect(persistedSession.activeProfile).toBe("docs");
    const persistedMsgs = asArray(detailRes.json?.messages).map(asRecord);
    expect(persistedMsgs).toHaveLength(2);
    expect(persistedMsgs[0]?.role).toBe("user");
    expect(persistedMsgs[1]?.role).toBe("assistant");
    expect(persistedMsgs[1]?.id).toBe(docsTurn1AssistantId);
    expect(persistedMsgs[1]?.parentMessageId).toBe(persistedMsgs[0]?.id);
    expect(persistedMsgs[1]?.aborted).toBe(false);
    const persistedCitations = asArray(persistedMsgs[1]?.citations).map(
      asRecord,
    );
    expect(
      persistedCitations.find((c) => c.page === docsSopPage)?.trustStatus,
    ).toBe("verified");

    const codeChatRes = await fetch(`${baseUrl}/api/v1/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        workspaceId: "ws-default",
        kbId: codeKbId,
        mode: "fallback",
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "text",
                text: "Explain SchedulerPipeline in Runtime Engine Architecture",
              },
            ],
          },
        ],
      }),
    });
    expect(codeChatRes.status).toBe(200);
    const codeEvents = parseUiStreamEvents(await codeChatRes.text());
    codeSessionId = String(
      asRecord(codeEvents.find((e) => e.type === "data-session")?.data)
        .sessionId,
    );
    expect(
      asRecord(codeEvents.find((e) => e.type === "data-profile")?.data).profile,
    ).toBe("code");
    const codeCitations = asArray(
      asRecord(codeEvents.find((e) => e.type === "data-citations")?.data)
        .citations,
    ).map(asRecord);
    const generatedCitation = codeCitations.find(
      (c) => c.page === codeArchPage,
    );
    expect(generatedCitation).toBeDefined();
    expect(generatedCitation?.trustStatus).toBe("generated");
    expect(generatedCitation?.kbMode).toBe("code");

    const abortController = new AbortController();
    const abortRequest = new Request(`${baseUrl}/api/v1/chat`, {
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
      signal: abortController.signal,
    });
    const abortResponse = await runtime!.app.fetch(abortRequest);
    expect(abortResponse.status).toBe(200);
    const reader = abortResponse.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let abortedSessionId = "";
    let sawFinish = false;
    let sseBuffer = "";
    while (!abortedSessionId) {
      const chunk = await reader!.read();
      if (chunk.done) break;
      sseBuffer += decoder.decode(chunk.value, { stream: true });
      const parsedEvents = parseUiStreamEvents(sseBuffer);
      const sessionEvt = parsedEvents.find((e) => e.type === "data-session");
      if (sessionEvt) {
        abortedSessionId = String(asRecord(sessionEvt.data).sessionId);
        sawFinish = parsedEvents.some((e) => e.type === "finish");
        abortController.abort("client-stop-mid-stream");
        break;
      }
    }
    expect(abortedSessionId.startsWith("cs_")).toBe(true);
    await reader!.cancel().catch(() => undefined);
    await Bun.sleep(50);

    const readyAfterAbort = await apiRequest(baseUrl, "/health/ready", {
      apiKey: "",
    });
    expect(readyAfterAbort.status).toBe(200);

    const abortedSessionRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${abortedSessionId}`,
      { apiKey: editorKey },
    );
    expect(abortedSessionRes.status).toBe(200);
    const abortedMsgs = asArray(abortedSessionRes.json?.messages).map(asRecord);
    expect(abortedMsgs.length).toBeGreaterThanOrEqual(2);
    const abortedAssistant = abortedMsgs.find((m) => m.role === "assistant");
    expect(abortedAssistant).toBeDefined();
    expect(sawFinish).toBe(false);
    expect(abortedAssistant?.aborted).toBe(true);

    const cleanupAborted = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${abortedSessionId}`,
      { method: "DELETE", apiKey: editorKey },
    );
    expect(cleanupAborted.status).toBe(200);
  });

  test("multi-turn branching, session search by title & message body, kbId filter, pinned sorting, rename, legacy import, and cascade DELETE", async () => {
    const turn2Res = await fetch(`${baseUrl}/api/v1/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        workspaceId: "ws-default",
        sessionId: docsSessionId,
        kbId: docsKbId,
        mode: "fallback",
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "text",
                text: `Follow-up check regarding ${uniqueBodyPhrase} and incident updates`,
              },
            ],
          },
        ],
      }),
    });
    expect(turn2Res.status).toBe(200);
    const turn2Events = parseUiStreamEvents(await turn2Res.text());
    const turn2SessionData = asRecord(
      turn2Events.find((e) => e.type === "data-session")?.data,
    );
    expect(turn2SessionData.sessionId).toBe(docsSessionId);
    expect(turn2SessionData.parentMessageId).toBe(docsTurn1AssistantId);
    const turn2UserId = String(turn2SessionData.userMessageId);

    const branchRes = await fetch(`${baseUrl}/api/v1/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editorKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        workspaceId: "ws-default",
        sessionId: docsSessionId,
        parentMessageId: docsTurn1AssistantId,
        kbId: docsKbId,
        mode: "fallback",
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "text",
                text: "Alternate branch: how often should status updates be posted?",
              },
            ],
          },
        ],
      }),
    });
    expect(branchRes.status).toBe(200);
    const branchEvents = parseUiStreamEvents(await branchRes.text());
    const branchSessionData = asRecord(
      branchEvents.find((e) => e.type === "data-session")?.data,
    );
    expect(branchSessionData.parentMessageId).toBe(docsTurn1AssistantId);
    const branchUserId = String(branchSessionData.userMessageId);
    expect(branchUserId).not.toBe(turn2UserId);

    const badParentRes = await apiRequest(baseUrl, "/api/v1/chat", {
      method: "POST",
      apiKey: editorKey,
      body: {
        workspaceId: "ws-default",
        sessionId: docsSessionId,
        parentMessageId: "cm_nonexistent_parent",
        kbId: docsKbId,
        mode: "fallback",
        messages: [{ role: "user", content: "Invalid branch parent" }],
      },
    });
    expect(badParentRes.status).toBe(400);

    const branchedDetail = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}`,
      { apiKey: viewerKey },
    );
    expect(branchedDetail.status).toBe(200);
    const branchedMsgs = asArray(branchedDetail.json?.messages).map(asRecord);
    const childrenOfTurn1 = branchedMsgs.filter(
      (m) => m.parentMessageId === docsTurn1AssistantId && m.role === "user",
    );
    expect(childrenOfTurn1.map((m) => String(m.id)).sort()).toEqual(
      [turn2UserId, branchUserId].sort(),
    );

    const renameRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: { title: "P1 Incident Escalation Runbook" },
      },
    );
    expect(renameRes.status).toBe(200);
    expect(asRecord(renameRes.json?.session).title).toBe(
      "P1 Incident Escalation Runbook",
    );

    const pinCodeRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${codeSessionId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: { pinned: true },
      },
    );
    expect(pinCodeRes.status).toBe(200);
    expect(asRecord(pinCodeRes.json?.session).pinned).toBe(true);

    const listPinnedRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/chat/sessions",
      { apiKey: viewerKey },
    );
    expect(listPinnedRes.status).toBe(200);
    const listedSessions = asArray(listPinnedRes.json?.sessions).map(asRecord);
    expect(listedSessions.length).toBeGreaterThanOrEqual(2);
    expect(listedSessions[0]?.id).toBe(codeSessionId);
    expect(listedSessions[0]?.pinned).toBe(true);

    const kbFilterRes = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/chat/sessions?kbId=${encodeURIComponent(codeKbId)}`,
      { apiKey: viewerKey },
    );
    expect(kbFilterRes.status).toBe(200);
    const codeOnlySessions = asArray(kbFilterRes.json?.sessions).map(asRecord);
    expect(codeOnlySessions.map((s) => String(s.id))).toEqual([codeSessionId]);

    const searchByTitleRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/chat/sessions?q=Escalation%20Runbook",
      { apiKey: viewerKey },
    );
    expect(searchByTitleRes.status).toBe(200);
    expect(
      asArray(searchByTitleRes.json?.sessions).map((s) =>
        String(asRecord(s).id),
      ),
    ).toEqual([docsSessionId]);

    const searchByBodyRes = await apiRequest(
      baseUrl,
      `/api/v1/workspaces/ws-default/chat/sessions?q=${encodeURIComponent(uniqueBodyPhrase)}`,
      { apiKey: viewerKey },
    );
    expect(searchByBodyRes.status).toBe(200);
    expect(
      asArray(searchByBodyRes.json?.sessions).map((s) =>
        String(asRecord(s).id),
      ),
    ).toEqual([docsSessionId]);

    const legacySessionId = "cs_legacy_import_e2e_01";
    const legacyAssistantId = "cm_legacy_import_a_01";
    const importPayload = {
      sessions: [
        {
          id: legacySessionId,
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
              id: legacyAssistantId,
              role: "assistant",
              content: "Legacy grounded response referencing incident SOP.",
            },
          ],
        },
      ],
    };

    const importFirstRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/chat/sessions/import",
      {
        method: "POST",
        apiKey: editorKey,
        body: importPayload,
      },
    );
    expect(importFirstRes.status).toBe(201);
    expect(importFirstRes.json?.importedCount).toBe(1);
    expect(importFirstRes.json?.skippedCount).toBe(0);

    const importSecondRes = await apiRequest(
      baseUrl,
      "/api/v1/workspaces/ws-default/chat/sessions/import",
      {
        method: "POST",
        apiKey: editorKey,
        body: importPayload,
      },
    );
    expect(importSecondRes.status).toBe(201);
    expect(importSecondRes.json?.importedCount).toBe(0);
    expect(importSecondRes.json?.skippedCount).toBe(1);

    const importedFeedbackRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/messages/${legacyAssistantId}/feedback`,
      {
        method: "POST",
        apiKey: viewerKey,
        body: {
          rating: "up",
          targetKbId: docsKbId,
          targetPage: docsSopPage,
        },
      },
    );
    expect(importedFeedbackRes.status).toBe(201);

    const deleteLegacyRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${legacySessionId}`,
      { method: "DELETE", apiKey: editorKey },
    );
    expect(deleteLegacyRes.status).toBe(200);
    expect(deleteLegacyRes.json?.deleted).toBe(true);

    const getDeletedRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${legacySessionId}`,
      { apiKey: editorKey },
    );
    expect(getDeletedRes.status).toBe(404);
    expect(await runtime!.db.listChatMessages(legacySessionId)).toHaveLength(0);
    expect(
      await runtime!.db.listChatFeedbackBySession(legacySessionId),
    ).toHaveLength(0);
  });

  test("share link lifecycle: editor+ enforcement, read-only snapshot without leaking actorKeyId, and revoke", async () => {
    const viewerShareRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}/share`,
      {
        method: "POST",
        apiKey: viewerKey,
        body: { expiresInHours: 24 },
      },
    );
    expect(viewerShareRes.status).toBe(403);

    const editorShareRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}/share`,
      {
        method: "POST",
        apiKey: editorKey,
        body: { expiresInHours: 24 },
      },
    );
    expect(editorShareRes.status).toBe(201);
    const shareToken = String(editorShareRes.json?.shareToken);
    expect(shareToken.startsWith("okf_shr_")).toBe(true);
    expect(typeof editorShareRes.json?.shareExpiresAt).toBe("string");

    const sharedSnapshotRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/shared/${encodeURIComponent(shareToken)}`,
      { apiKey: viewerKey },
    );
    expect(sharedSnapshotRes.status).toBe(200);
    const sharedSession = asRecord(sharedSnapshotRes.json?.session);
    expect(sharedSession.id).toBe(docsSessionId);
    expect(sharedSession.title).toBe("P1 Incident Escalation Runbook");
    expect("actorKeyId" in sharedSession).toBe(false);
    expect("actorUserId" in sharedSession).toBe(false);
    expect(sharedSession.actorKeyId).toBeUndefined();
    expect(sharedSession.actorUserId).toBeUndefined();
    const sharedMessages = asArray(sharedSnapshotRes.json?.messages);
    expect(sharedMessages.length).toBeGreaterThanOrEqual(4);

    const viewerRevokeRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}/share`,
      { method: "DELETE", apiKey: viewerKey },
    );
    expect(viewerRevokeRes.status).toBe(403);

    const editorRevokeRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}/share`,
      { method: "DELETE", apiKey: editorKey },
    );
    expect(editorRevokeRes.status).toBe(200);
    expect(editorRevokeRes.json?.revoked).toBe(true);

    const afterRevokeRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/shared/${encodeURIComponent(shareToken)}`,
      { apiKey: viewerKey },
    );
    expect(afterRevokeRes.status).toBe(404);
  });

  test("feedback and KB governance loop: down feedback with tags/target page, KB feedback list, and triaged -> resolved lifecycle", async () => {
    const submitFeedbackRes = await apiRequest(
      baseUrl,
      `/api/v1/chat/messages/${docsTurn1AssistantId}/feedback`,
      {
        method: "POST",
        apiKey: viewerKey,
        body: {
          rating: "down",
          tags: ["content_stale", "citation_inaccurate"],
          comment: "Escalation SLA should reflect updated Q4 paging window",
          targetKbId: docsKbId,
          targetPage: docsSopPage,
        },
      },
    );
    expect(submitFeedbackRes.status).toBe(201);
    const createdFeedback = asRecord(submitFeedbackRes.json?.feedback);
    const feedbackId = String(createdFeedback.id);
    expect(feedbackId.startsWith("cfb_")).toBe(true);
    expect(createdFeedback.rating).toBe("down");
    expect(asArray(createdFeedback.tags)).toEqual([
      "content_stale",
      "citation_inaccurate",
    ]);
    expect(createdFeedback.targetKbId).toBe(docsKbId);
    expect(createdFeedback.targetPage).toBe(docsSopPage);
    expect(createdFeedback.governanceStatus).toBe("open");

    const sessionWithFeedback = await apiRequest(
      baseUrl,
      `/api/v1/chat/sessions/${docsSessionId}`,
      { apiKey: viewerKey },
    );
    expect(sessionWithFeedback.status).toBe(200);
    const ratedMsg = asArray(sessionWithFeedback.json?.messages)
      .map(asRecord)
      .find((m) => m.id === docsTurn1AssistantId);
    expect(asRecord(ratedMsg?.feedback).id).toBe(feedbackId);
    expect(asRecord(ratedMsg?.feedback).rating).toBe("down");

    const viewerListKbFeedback = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback`,
      { apiKey: viewerKey },
    );
    expect(viewerListKbFeedback.status).toBe(403);

    const editorListOpen = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback?status=open&rating=down`,
      { apiKey: editorKey },
    );
    expect(editorListOpen.status).toBe(200);
    const openItems = asArray(editorListOpen.json?.feedback).map(asRecord);
    expect(openItems.some((item) => item.id === feedbackId)).toBe(true);

    const viewerPatchGovernance = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback/${feedbackId}`,
      {
        method: "PATCH",
        apiKey: viewerKey,
        body: { governanceStatus: "triaged" },
      },
    );
    expect(viewerPatchGovernance.status).toBe(403);

    const triageRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback/${feedbackId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: {
          governanceStatus: "triaged",
          comment: "Assigned to SRE documentation owner",
        },
      },
    );
    expect(triageRes.status).toBe(200);
    expect(asRecord(triageRes.json?.feedback).governanceStatus).toBe("triaged");
    expect(asRecord(triageRes.json?.feedback).comment).toBe(
      "Assigned to SRE documentation owner",
    );

    const editorListTriaged = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback?status=triaged`,
      { apiKey: editorKey },
    );
    expect(editorListTriaged.status).toBe(200);
    expect(
      asArray(editorListTriaged.json?.feedback).some(
        (item) => asRecord(item).id === feedbackId,
      ),
    ).toBe(true);

    const resolveRes = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback/${feedbackId}`,
      {
        method: "PATCH",
        apiKey: editorKey,
        body: {
          governanceStatus: "resolved",
          comment: "Updated SOP escalation section and re-verified page",
        },
      },
    );
    expect(resolveRes.status).toBe(200);
    expect(asRecord(resolveRes.json?.feedback).governanceStatus).toBe(
      "resolved",
    );

    const editorListResolved = await apiRequest(
      baseUrl,
      `/api/v1/kbs/${docsKbId}/feedback?status=resolved`,
      { apiKey: editorKey },
    );
    expect(editorListResolved.status).toBe(200);
    expect(
      asArray(editorListResolved.json?.feedback).some(
        (item) => asRecord(item).id === feedbackId,
      ),
    ).toBe(true);
  });
});
