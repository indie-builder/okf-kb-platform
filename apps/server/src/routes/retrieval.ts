import * as AR from "@okf-kb/agent-runtime";
import * as S from "@okf-kb/shared";
import * as AI from "ai";
import { z } from "zod";
import { ChatService } from "../services/chat-service.js";
import { badRequest } from "../services/errors.js";
import { toPrincipal } from "../services/kb/types.js";
import type { KbService } from "../services/kb-service.js";
import * as H from "./helpers.js";

type DataParts = {
  session: S.ChatSessionDataPart;
  profile: S.ChatProfileDataPart;
  citations: { citations: S.KbCitation[] };
  meta: S.ChatMetaDataPart;
};
const UTF8 = new TextEncoder();
const sse = (v: unknown) => UTF8.encode(`data: ${JSON.stringify(v)}\n\n`);
const elapsedMs = (t0: number) =>
  Math.round((performance.now() - t0) * 100) / 100;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const L = S.RETRIEVAL_LIMITS;
const { s1, os, ob, tstr: t1, intMax, mode: Mode } = H.Z;
const os1 = s1.optional();
const optPaths = z
  .array(s1.max(L.sourcePathCharacters))
  .max(L.sourcePathHints)
  .optional();
const Scope = { kbId: os1, kbIds: z.array(s1).optional(), workspaceId: os1 };
const OPT_CITE_KEYS =
  "kbName kbMode excerpt trustStatus verifiedAt generatedAt sources".split(
    " ",
  ) as (keyof AR.KbCitation)[];
const SSE_HDR = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
};
const ChatMsgSchema = z.looseObject({
  id: os,
  role: z.enum(["user", "assistant", "system"]),
  parts: z.array(z.looseObject({ type: s1, text: os })).optional(),
  content: os,
});
type InMsg = z.infer<typeof ChatMsgSchema>;
const ChatBody = z.object({
  ...Scope,
  id: os,
  sessionId: os1,
  parentMessageId: s1.nullable().optional(),
  messages: z.array(ChatMsgSchema).min(1),
  mode: Mode,
  maxTurns: intMax(20),
  strictCitation: ob,
  verifiedOnly: ob,
  includeMermaid: ob,
  pathHints: optPaths,
  compareMode: ob,
});
const SearchBody = z.object({
  ...Scope,
  query: t1(L.queryCharacters),
  paths: optPaths,
  limit: intMax(L.searchResults),
  mode: z
    .preprocess(
      (v) => (v === "hybrid" ? "graph" : v),
      S.KbSearchModeSchema.optional(),
    )
    .optional(),
  expandHops: z.union([z.literal(0), z.literal(1)]).optional(),
  includeRaw: ob,
  trust: S.KbSearchTrustSchema.optional(),
});
const AskBody = z.object({
  ...Scope,
  question: t1(L.questionCharacters),
  maxTurns: intMax(20),
  mode: Mode,
  stream: ob,
  conversationHistory: z.array(S.KbAskMessageSchema).optional(),
  history: z.array(S.KbAskMessageSchema).optional(),
});

export function createRetrievalRoutes(
  kb: KbService,
  providedChat?: ChatService,
) {
  const chat =
    providedChat ??
    new ChatService({ db: kb.db, kbService: kb, authService: kb.authService });
  const r = H.createRouter();
  const { g, pj } = H.bind(r);
  const checkQuota = async (
    a: H.Actor,
    sc: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ) => {
    const { accessibleKbs: kbs } = await kb.validateRetrievalScope(a, sc);
    const ids = sc.workspaceId
      ? [sc.workspaceId]
      : kbs.map((k) => k.workspaceId);
    const wsIds = [...new Set(ids)];
    for (const id of wsIds) await kb.assertWorkspaceTokenQuota(id);
    return { kbs, wsIds };
  };
  const tok = (v: number | undefined, n: number, m = 0) =>
    v && v > 0 ? v : Math.max(m, Math.ceil(n / 4));
  const meter = (
    ws: string,
    kid: string | null | undefined,
    md: string,
    mt: Record<string, unknown>,
    c: [number, number, number?, number?],
  ) =>
    void kb.recordUsageBestEffort(
      ws,
      kid ?? null,
      "qa",
      tok(c[2], c[0], 1),
      tok(c[3], c[1]),
      md,
      mt,
    );
  g("/jobs/:jobId", kb.getCompileJob.bind(kb), "job");
  pj("/search", SearchBody, (a, _, d) => kb.search(a, d));
  pj("/read", S.KbReadRequestSchema, (a, _, d) => kb.readSections(a, d));
  pj("/read/batch", S.BatchReadRequestSchema, (a, _, d) => kb.readBatch(a, d));
  pj("/context/pack", S.ContextPackRequestSchema, (a, _, d) =>
    kb.packContext(a, d),
  );
  pj("/ask", AskBody, async (a, _, d, _2, c) => {
    const { conversationHistory, stream: want, ...rest } = d;
    const ask = { ...rest, history: conversationHistory ?? d.history };
    const acc = (c.req.header("accept") ?? "").toLowerCase();
    const isSse = want ?? acc.includes("text/event-stream");
    if (!isSse) return kb.runAsk(a, ask);
    const { kbs, wsIds } = await checkQuota(a, ask);
    const ports = kb.buildQaSearchPort(a, kbs);
    const { ac, cleanup } = linkedAbort(c.req.raw.signal);
    const kbId = ask.kbId ?? (kbs.length === 1 ? kbs[0]?.id : null);
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(ctl) {
        try {
          for await (const ev of AR.streamKbQaAgent({
            ...ask,
            ports,
            mode: ask.mode ?? "auto",
            anthropicApiKey: kb.config.anthropicApiKey,
            abortController: ac,
          })) {
            if (ac.signal.aborted || closed) break;
            if (ev.type === "done" && wsIds[0])
              meter(wsIds[0], kbId, ev.mode, { stream: true }, [
                ask.question.length,
                ev.answer.length,
                ev.inputTokens,
                ev.outputTokens,
              ]);
            ctl.enqueue(sse(mapAgentEvent(ev)));
          }
        } catch (err) {
          if (!ac.signal.aborted && !closed)
            ctl.enqueue(sse({ type: "error", message: errMsg(err) }));
        } finally {
          cleanup();
          if (!closed) {
            closed = true;
            ctl.close();
          }
        }
      },
      cancel() {
        closed = true;
        ac.abort();
        cleanup();
      },
    });
    return new Response(stream, { status: 200, headers: SSE_HDR });
  });
  pj("/chat", ChatBody, async (a, _, d, _2, c) => {
    const { question, history } = extractChatInput(d.messages);
    const traceId = c.get("traceId");
    const requestedKbIds = [
      ...new Set([...(d.kbId ? [d.kbId] : []), ...(d.kbIds ?? [])]),
    ];
    const existing = d.sessionId
      ? (await chat.reqSession(a, d.sessionId)).session
      : undefined;
    const workspaceId = d.workspaceId ?? existing?.workspaceId;
    const kbIds = requestedKbIds.length
      ? requestedKbIds
      : existing?.kbIds.length
        ? existing.kbIds
        : [...(toPrincipal(a).allowedKbIds ?? [])];
    const { kbs: accessibleKbs } = await checkQuota(a, { workspaceId, kbIds });
    if (
      !workspaceId &&
      new Set(accessibleKbs.map((kb) => kb.workspaceId)).size > 1
    )
      throw badRequest("Select a single workspace for a saved conversation.");
    const prof = await kb.resolveChatScopeProfile(a, accessibleKbs);
    const turn = await chat.prepareChatTurn(a, {
      existing,
      parentMessageId: d.parentMessageId,
      workspaceId,
      requestedKbIds: kbIds,
      accessibleKbs,
      activeProfile: prof.profile,
      question,
      traceId,
    });
    const { session: sess, userMessage: uMsg, assistantMessageId: aid } = turn;
    const ports = kb.buildQaSearchPort(a, accessibleKbs);
    const { ac, cleanup } = linkedAbort(c.req.raw.signal);
    const sig = ac.signal;
    const qa = prof.qaConfig;
    const stream = AI.createUIMessageStream<AI.UIMessage<never, DataParts>>({
      execute: async ({ writer: w }) => {
        const t0 = performance.now();
        let textId: string | null = null;
        let textPart: { type: "text"; text: string } | null = null;
        let textSeq = 0;
        let toolSeq = 0;
        let sentCites = false;
        let plain = "";
        let cites: S.KbCitation[] = [];
        let ttftMs: number | undefined;
        let doneEv: Extract<AR.KbQaStreamEvent, { type: "done" }> | undefined;
        let aborted = false;
        const pending = new Map<string, string[]>();
        const parts: Array<Record<string, unknown>> = [];
        const toolParts = new Map<string, Record<string, unknown>>();
        const both = <T extends Parameters<typeof w.write>[0]>(part: T) => {
          w.write(part);
          parts.push(part as Record<string, unknown>);
        };
        const closeText = () => {
          if (!textId) return;
          w.write({ type: "text-end", id: textId });
          textId = null;
          textPart = null;
        };
        const emitText = (txt: string) => {
          if (!textId) {
            textId = `text_${++textSeq}`;
            w.write({ type: "text-start", id: textId });
            textPart = { type: "text", text: "" };
            parts.push(textPart);
          }
          w.write({ type: "text-delta", id: textId, delta: txt });
          if (textPart) textPart.text += txt;
          plain += txt;
        };
        const emitCites = (list: S.KbCitation[]) => {
          sentCites = true;
          cites = list;
          both({ type: "data-citations", data: { citations: list } });
          for (const ci of list)
            both({
              type: "source-document" as const,
              sourceId: `${ci.kbId ?? "kb"}:${ci.ref}`,
              mediaType: "text/markdown",
              title: ci.title || ci.ref,
              filename: ci.page,
            });
        };
        w.write({ type: "start" });
        w.write({
          type: "data-session",
          data: {
            sessionId: sess.id,
            title: sess.title,
            userMessageId: uMsg.id,
            assistantMessageId: aid,
            parentMessageId: uMsg.parentMessageId ?? null,
          },
        });
        both({
          type: "data-profile",
          data: { profile: prof.profile, kbBadges: prof.kbBadges },
        });
        try {
          for await (const ev of AR.streamKbQaAgent({
            ...d,
            question,
            ports,
            kbIds,
            history,
            mode: d.mode ?? "auto",
            profile: prof.profile,
            strictCitation:
              d.strictCitation ?? qa?.defaultStrictCitation ?? false,
            customInstructions: qa?.customInstructions,
            answerTemplate: qa?.answerTemplate,
            anthropicApiKey: kb.config.anthropicApiKey,
            abortController: ac,
          })) {
            if (sig.aborted && ev.type !== "done") {
              aborted = true;
              break;
            }
            if (ev.type === "tool_call") {
              closeText();
              const id = `call_${++toolSeq}`;
              const nm = ev.tool;
              const inp = toRecord(ev.input);
              const st = pending.get(nm) ?? [];
              st.push(id);
              pending.set(nm, st);
              const base = { toolCallId: id, toolName: nm, input: inp };
              w.write({ type: "tool-input-available", ...base, dynamic: true });
              const tp = {
                type: "dynamic-tool",
                ...base,
                state: "input-available",
              };
              toolParts.set(id, tp);
              parts.push(tp);
            } else if (ev.type === "tool_result") {
              const nm = ev.tool;
              const id = pending.get(nm)?.shift() ?? `call_${++toolSeq}`;
              const output = ev.output ?? { summary: ev.summary };
              w.write({
                type: "tool-output-available",
                toolCallId: id,
                output,
                dynamic: true,
              });
              const tp = toolParts.get(id);
              if (tp) Object.assign(tp, { state: "output-available", output });
              else
                parts.push({
                  type: "dynamic-tool",
                  toolCallId: id,
                  toolName: nm,
                  state: "output-available",
                  output,
                });
            } else if (ev.type === "delta" && ev.text) {
              ttftMs ??= elapsedMs(t0);
              emitText(ev.text);
            } else if (ev.type === "citations") {
              emitCites(ev.citations.map(mapCitation));
            } else if (ev.type === "done") {
              doneEv = ev;
              const { mode, answer, citations, inputTokens, outputTokens } = ev;
              ttftMs = ev.ttftMs ?? ttftMs;
              aborted = aborted || Boolean(ev.aborted) || sig.aborted;
              if (!aborted && !plain && answer.trim()) emitText(answer);
              closeText();
              const mapped = citations.map(mapCitation);
              if (!sentCites && mapped.length > 0) emitCites(mapped);
              const meta: S.ChatMetaDataPart = H.compact({
                mode,
                latencyMs: ev.latencyMs ?? elapsedMs(t0),
                ttftMs,
                inputTokens,
                outputTokens,
                traceId: traceId || undefined,
                aborted,
              });
              parts.push({ type: "data-meta", data: meta });
              if (!sig.aborted) {
                w.write({ type: "data-meta", data: meta });
                const finishReason = aborted ? "other" : "stop";
                w.write({ type: "finish", finishReason });
              }
            }
          }
        } catch (err) {
          if (sig.aborted) aborted = true;
          else {
            closeText();
            w.write({ type: "error", errorText: errMsg(err) });
          }
        } finally {
          cleanup();
          const finalAborted = aborted || sig.aborted;
          if (plain.length > 0 || parts.length > 1 || finalAborted) {
            const singleKb = sess.kbIds.length === 1 ? sess.kbIds[0] : null;
            const { mode = null, latencyMs } = doneEv ?? {};
            const cnt: [number, number, number?, number?] = [
              question.length,
              plain.length,
              doneEv?.inputTokens,
              doneEv?.outputTokens,
            ];
            const mt = { sessionId: sess.id };
            meter(
              sess.workspaceId,
              d.kbId ?? singleKb,
              mode ?? "chat",
              mt,
              cnt,
            );
            await chat
              .persistAssistantMessage({
                id: aid,
                sessionId: sess.id,
                parentMessageId: uMsg.id,
                parts,
                plainText: plain,
                mode,
                profileUsed: prof.profile,
                citations: cites,
                inputTokens: doneEv?.inputTokens ?? null,
                outputTokens: doneEv?.outputTokens ?? null,
                latencyMs: latencyMs ?? elapsedMs(t0),
                ttftMs: ttftMs ?? null,
                aborted: finalAborted,
                traceId: traceId ?? null,
              })
              .catch(() => undefined);
          }
        }
      },
    });
    return AI.createUIMessageStreamResponse({ stream });
  });
  return r;
}

function extractChatInput(messages: InMsg[]) {
  const txt = (m: InMsg) =>
    m.parts
      ?.filter((x) => x.type === "text" && x.text)
      .map((x) => x.text)
      .join("")
      .trim() ||
    m.content?.trim() ||
    "";
  const idx = messages.findLastIndex((m) => m.role === "user");
  if (idx < 0)
    throw badRequest("Chat request must include at least one user message.");
  const question = txt(messages[idx]!);
  if (!question)
    throw badRequest("The latest user message must contain non-empty text.");
  if (question.length > L.questionCharacters)
    throw badRequest(
      `Question exceeds maximum length of ${L.questionCharacters} characters.`,
    );
  const history: S.KbAskMessage[] = messages.slice(0, idx).flatMap((m) => {
    if (m.role === "system") return [];
    const content = txt(m);
    return content ? [{ role: m.role, content }] : [];
  });
  return { question, history };
}

function linkedAbort(signal: AbortSignal) {
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal.reason);
  if (signal.aborted) ac.abort(signal.reason);
  else signal.addEventListener("abort", onAbort, { once: true });
  return { ac, cleanup: () => signal.removeEventListener("abort", onAbort) };
}

function mapCitation(c: AR.KbCitation): S.KbCitation {
  const { kbId, pagePath: page, title } = c;
  const ref = c.sectionAnchor ? `${page}#${c.sectionAnchor}` : page;
  const out: Record<string, unknown> = { kbId, page, ref, title };
  if (c.index !== undefined) out.index = c.index;
  if (c.sectionAnchor) out.section = c.sectionAnchor;
  if (c.sectionHeading) out.heading = c.sectionHeading;
  for (const k of OPT_CITE_KEYS) if (c[k]) out[k] = c[k];
  return out as S.KbCitation;
}

function mapAgentEvent(ev: AR.KbQaStreamEvent): S.KbAskStreamEvent {
  if (ev.type === "tool_call") return { ...ev, input: toRecord(ev.input) };
  if (ev.type === "tool_result")
    return { type: ev.type, tool: ev.tool, summary: ev.summary };
  if (ev.type === "delta") return ev;
  const citations = ev.citations.map(mapCitation);
  return ev.type === "citations"
    ? { type: ev.type, citations }
    : { type: ev.type, answer: ev.answer, citations, mode: ev.mode };
}

const toRecord = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : v === undefined
      ? {}
      : { value: v };
