import {
  type KbCitation as AgentCitation,
  type KbQaStreamEvent,
  streamKbQaAgent,
} from "@okf-kb/agent-runtime";
import {
  BatchReadRequestSchema,
  type ChatMetaDataPart,
  type ChatProfileDataPart,
  type ChatSessionDataPart,
  ContextPackRequestSchema,
  type KbAskMessage,
  KbAskMessageSchema,
  type KbAskStreamEvent,
  type KbCitation,
  KbReadRequestSchema,
  KbSearchModeSchema,
  RETRIEVAL_LIMITS,
} from "@okf-kb/shared";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from "ai";
import { Hono } from "hono";
import { z } from "zod";
import type { AppVariables } from "../services/auth.js";
import { ChatService } from "../services/chat-service.js";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

type OkfChatUIMessage = UIMessage<
  never,
  {
    session: ChatSessionDataPart;
    profile: ChatProfileDataPart;
    citations: { citations: KbCitation[] };
    meta: ChatMetaDataPart;
  }
>;

const UTF8_ENCODER = new TextEncoder();

const ChatMessagePartSchema = z.looseObject({
  type: z.string().min(1),
  text: z.string().optional(),
});

const ChatMessageSchema = z.looseObject({
  id: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]),
  parts: z.array(ChatMessagePartSchema).optional(),
  content: z.string().optional(),
});

const HttpChatBodySchema = z.object({
  id: z.string().optional(),
  sessionId: z.string().min(1).optional(),
  parentMessageId: z.string().min(1).nullable().optional(),
  messages: z.array(ChatMessageSchema).min(1),
  workspaceId: z.string().min(1).optional(),
  kbId: z.string().min(1).optional(),
  kbIds: z.array(z.string().min(1)).optional(),
  mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
  maxTurns: z.number().int().min(1).max(20).optional(),
  strictCitation: z.boolean().optional(),
  verifiedOnly: z.boolean().optional(),
  includeMermaid: z.boolean().optional(),
  pathHints: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sourcePathCharacters))
    .max(RETRIEVAL_LIMITS.sourcePathHints)
    .optional(),
  compareMode: z.boolean().optional(),
});

function extractChatMessageText(
  message: z.infer<typeof ChatMessageSchema>,
): string {
  if (Array.isArray(message.parts) && message.parts.length > 0) {
    const joined = message.parts
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (joined) return joined;
  }
  return typeof message.content === "string" ? message.content.trim() : "";
}

const HttpSearchBodySchema = z.object({
  kbId: z.string().min(1).optional(),
  kbIds: z.array(z.string().min(1)).optional(),
  workspaceId: z.string().min(1).optional(),
  query: z.string().trim().min(1).max(RETRIEVAL_LIMITS.queryCharacters),
  paths: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sourcePathCharacters))
    .max(RETRIEVAL_LIMITS.sourcePathHints)
    .optional(),
  limit: z.number().int().min(1).max(RETRIEVAL_LIMITS.searchResults).optional(),
  mode: KbSearchModeSchema.optional(),
});

const HttpAskBodySchema = z.object({
  kbId: z.string().min(1).optional(),
  kbIds: z.array(z.string().min(1)).optional(),
  workspaceId: z.string().min(1).optional(),
  question: z.string().trim().min(1).max(RETRIEVAL_LIMITS.questionCharacters),
  maxTurns: z.number().int().min(1).max(20).optional(),
  mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
  stream: z.boolean().optional(),
  conversationHistory: z.array(KbAskMessageSchema).optional(),
  history: z.array(KbAskMessageSchema).optional(),
});

export function createRetrievalRoutes(
  kbService: KbService,
  providedChatService?: ChatService,
) {
  const chatService =
    providedChatService ??
    new ChatService({
      db: kbService.db,
      kbService,
      authService: kbService.authService,
    });
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/jobs/:jobId", async (c) => {
    const job = await kbService.getCompileJob(
      c.get("principal") ?? c.get("auth"),
      c.req.param("jobId"),
    );
    return c.json({ job });
  });

  routes.post("/search", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpSearchBodySchema.parse(body);
    const response = await kbService.search(
      c.get("principal") ?? c.get("auth"),
      parsed,
    );
    return c.json(response);
  });

  routes.post("/read", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = KbReadRequestSchema.parse(body);
    const response = await kbService.readSections(
      c.get("principal") ?? c.get("auth"),
      parsed,
    );
    return c.json(response);
  });

  routes.post("/read/batch", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = BatchReadRequestSchema.parse(body);
    const response = await kbService.readBatch(
      c.get("principal") ?? c.get("auth"),
      parsed,
    );
    return c.json(response);
  });

  routes.post("/context/pack", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = ContextPackRequestSchema.parse(body);
    const response = await kbService.packContext(
      c.get("principal") ?? c.get("auth"),
      parsed,
    );
    return c.json(response);
  });

  routes.post("/ask", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpAskBodySchema.parse(body);

    const actor = c.get("principal") ?? c.get("auth");
    const acceptHeader = (c.req.header("accept") ?? "").toLowerCase();
    const wantsStream =
      parsed.stream === true ||
      (parsed.stream !== false && acceptHeader.includes("text/event-stream"));

    const askParams = {
      workspaceId: parsed.workspaceId,
      kbId: parsed.kbId,
      kbIds: parsed.kbIds,
      question: parsed.question,
      maxTurns: parsed.maxTurns,
      mode: parsed.mode,
      history: parsed.conversationHistory ?? parsed.history,
    };

    if (!wantsStream) {
      const result = await kbService.runAsk(actor, askParams);
      return c.json(result);
    }

    const { accessibleKbs } = await kbService.validateRetrievalScope(actor, {
      workspaceId: askParams.workspaceId,
      kbId: askParams.kbId,
      kbIds: askParams.kbIds,
    });
    const askWorkspaceIds = Array.from(
      new Set(
        askParams.workspaceId
          ? [askParams.workspaceId]
          : accessibleKbs.map((kb) => kb.workspaceId),
      ),
    );
    for (const wsId of askWorkspaceIds) {
      await kbService.assertWorkspaceTokenQuota(wsId);
    }

    const ports = kbService.buildQaSearchPort(actor, {
      workspaceId: askParams.workspaceId,
      kbId: askParams.kbId,
      kbIds: askParams.kbIds,
    });
    const { abortController, cleanup } = createLinkedAbortController(
      c.req.raw.signal,
    );

    let streamClosed = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const rawEvent of streamKbQaAgent({
            question: askParams.question,
            ports,
            kbId: askParams.kbId,
            kbIds: askParams.kbIds,
            history: askParams.history,
            maxTurns: askParams.maxTurns,
            mode: askParams.mode ?? "auto",
            anthropicApiKey: kbService.config.anthropicApiKey,
            abortController,
          })) {
            if (abortController.signal.aborted || streamClosed) break;
            if (rawEvent.type === "done" && askWorkspaceIds[0]) {
              const inTokens =
                rawEvent.inputTokens && rawEvent.inputTokens > 0
                  ? rawEvent.inputTokens
                  : Math.max(1, Math.ceil(askParams.question.length / 4));
              const outTokens =
                rawEvent.outputTokens && rawEvent.outputTokens > 0
                  ? rawEvent.outputTokens
                  : Math.ceil(rawEvent.answer.length / 4);
              void kbService.recordUsageBestEffort(
                askWorkspaceIds[0],
                askParams.kbId ??
                  (accessibleKbs.length === 1 ? accessibleKbs[0]?.id : null),
                "qa",
                inTokens,
                outTokens,
                rawEvent.mode,
                { stream: true },
              );
            }
            const event = mapAgentStreamEvent(rawEvent);
            controller.enqueue(
              UTF8_ENCODER.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          }
        } catch (error) {
          if (!abortController.signal.aborted && !streamClosed) {
            const message =
              error instanceof Error ? error.message : String(error);
            controller.enqueue(
              UTF8_ENCODER.encode(
                `data: ${JSON.stringify({ type: "error", message })}\n\n`,
              ),
            );
          }
        } finally {
          cleanup();
          if (!streamClosed) {
            streamClosed = true;
            controller.close();
          }
        }
      },
      cancel() {
        streamClosed = true;
        abortController.abort();
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  routes.post("/chat", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpChatBodySchema.parse(body);

    let lastUserIndex = -1;
    for (let i = parsed.messages.length - 1; i >= 0; i -= 1) {
      if (parsed.messages[i]?.role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex < 0) {
      throw badRequest("Chat request must include at least one user message.");
    }
    const question = extractChatMessageText(parsed.messages[lastUserIndex]!);
    if (!question) {
      throw badRequest("The latest user message must contain non-empty text.");
    }
    if (question.length > RETRIEVAL_LIMITS.questionCharacters) {
      throw badRequest(
        `Question exceeds maximum length of ${RETRIEVAL_LIMITS.questionCharacters} characters.`,
      );
    }

    const history: KbAskMessage[] = [];
    for (let i = 0; i < lastUserIndex; i += 1) {
      const msg = parsed.messages[i];
      if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
      const content = extractChatMessageText(msg);
      if (content) {
        history.push({ role: msg.role, content });
      }
    }

    const actor = c.get("principal") ?? c.get("auth");
    const traceId = c.get("traceId");
    const requestedKbIds = Array.from(
      new Set([...(parsed.kbId ? [parsed.kbId] : []), ...(parsed.kbIds ?? [])]),
    );
    const { accessibleKbs } = await kbService.validateRetrievalScope(actor, {
      workspaceId: parsed.workspaceId,
      kbId: parsed.kbId,
      kbIds: parsed.kbIds,
    });
    const chatWorkspaceIds = Array.from(
      new Set(
        parsed.workspaceId
          ? [parsed.workspaceId]
          : accessibleKbs.map((kb) => kb.workspaceId),
      ),
    );
    for (const wsId of chatWorkspaceIds) {
      await kbService.assertWorkspaceTokenQuota(wsId);
    }

    const scopeProfile = await kbService.resolveChatScopeProfile(
      actor,
      accessibleKbs,
    );

    const turn = await chatService.prepareChatTurn(actor, {
      sessionId: parsed.sessionId,
      parentMessageId: parsed.parentMessageId,
      workspaceId: parsed.workspaceId,
      requestedKbIds,
      accessibleKbs,
      activeProfile: scopeProfile.profile,
      question,
      traceId,
    });

    const ports = kbService.buildQaSearchPort(actor, {
      workspaceId: parsed.workspaceId ?? turn.session.workspaceId,
      kbId: parsed.kbId,
      kbIds:
        parsed.kbIds ??
        (turn.session.kbIds.length > 0 ? turn.session.kbIds : undefined),
    });
    const { abortController, cleanup } = createLinkedAbortController(
      c.req.raw.signal,
    );

    const effectiveStrictCitation =
      parsed.strictCitation ??
      scopeProfile.qaConfig?.defaultStrictCitation ??
      false;

    const stream = createUIMessageStream<OkfChatUIMessage>({
      execute: async ({ writer }) => {
        const turnStartedAt = performance.now();
        let activeTextId: string | null = null;
        let textSeq = 0;
        let toolSeq = 0;
        let wroteAnyText = false;
        let emittedCitations = false;
        let plainTextBuffer = "";
        let latestCitations: KbCitation[] = [];
        let resolvedMode: "claude-agent-sdk" | "extractive-fallback" | null =
          null;
        let latencyMs: number | undefined;
        let ttftMs: number | undefined;
        let inputTokens: number | undefined;
        let outputTokens: number | undefined;
        let wasAborted = false;

        const pendingToolCalls = new Map<string, string[]>();
        const persistedParts: Array<Record<string, unknown>> = [];
        const toolPartById = new Map<string, Record<string, unknown>>();
        let activeTextPart: { type: "text"; text: string } | null = null;

        const closeTextBlock = () => {
          if (!activeTextId) return;
          writer.write({ type: "text-end", id: activeTextId });
          activeTextId = null;
          activeTextPart = null;
        };

        const emitCitations = (citations: KbCitation[]) => {
          emittedCitations = true;
          latestCitations = citations;
          writer.write({
            type: "data-citations",
            data: { citations },
          });
          persistedParts.push({
            type: "data-citations",
            data: { citations },
          });
          for (const citation of citations) {
            const sourcePart = {
              type: "source-document" as const,
              sourceId: `${citation.kbId ?? "kb"}:${citation.ref}`,
              mediaType: "text/markdown",
              title: citation.title || citation.ref,
              filename: citation.page,
            };
            writer.write(sourcePart);
            persistedParts.push(sourcePart);
          }
        };

        const sessionData: ChatSessionDataPart = {
          sessionId: turn.session.id,
          title: turn.session.title,
          userMessageId: turn.userMessage.id,
          assistantMessageId: turn.assistantMessageId,
          parentMessageId: turn.userMessage.parentMessageId ?? null,
        };
        const profileData: ChatProfileDataPart = {
          profile: scopeProfile.profile,
          kbBadges: scopeProfile.kbBadges,
        };

        writer.write({ type: "start" });
        writer.write({ type: "data-session", data: sessionData });
        writer.write({ type: "data-profile", data: profileData });
        persistedParts.push({ type: "data-profile", data: profileData });

        try {
          for await (const rawEvent of streamKbQaAgent({
            question,
            ports,
            kbId: parsed.kbId,
            kbIds:
              parsed.kbIds ??
              (turn.session.kbIds.length > 0 ? turn.session.kbIds : undefined),
            history,
            maxTurns: parsed.maxTurns,
            mode: parsed.mode ?? "auto",
            profile: scopeProfile.profile,
            strictCitation: effectiveStrictCitation,
            verifiedOnly: parsed.verifiedOnly,
            includeMermaid: parsed.includeMermaid,
            pathHints: parsed.pathHints,
            compareMode: parsed.compareMode,
            customInstructions: scopeProfile.qaConfig?.customInstructions,
            answerTemplate: scopeProfile.qaConfig?.answerTemplate,
            anthropicApiKey: kbService.config.anthropicApiKey,
            abortController,
          })) {
            if (abortController.signal.aborted && rawEvent.type !== "done") {
              wasAborted = true;
              break;
            }
            switch (rawEvent.type) {
              case "tool_call": {
                closeTextBlock();
                const toolCallId = `call_${++toolSeq}`;
                const stack = pendingToolCalls.get(rawEvent.tool) ?? [];
                stack.push(toolCallId);
                pendingToolCalls.set(rawEvent.tool, stack);
                const inputRecord = toRecord(rawEvent.input);
                writer.write({
                  type: "tool-input-available",
                  toolCallId,
                  toolName: rawEvent.tool,
                  input: inputRecord,
                  dynamic: true,
                });
                const toolPart: Record<string, unknown> = {
                  type: "dynamic-tool",
                  toolCallId,
                  toolName: rawEvent.tool,
                  state: "input-available",
                  input: inputRecord,
                };
                toolPartById.set(toolCallId, toolPart);
                persistedParts.push(toolPart);
                break;
              }
              case "tool_result": {
                const stack = pendingToolCalls.get(rawEvent.tool);
                const toolCallId = stack?.shift() ?? `call_${++toolSeq}`;
                const outputPayload = rawEvent.output ?? {
                  summary: rawEvent.summary,
                };
                writer.write({
                  type: "tool-output-available",
                  toolCallId,
                  output: outputPayload,
                  dynamic: true,
                });
                const existingPart = toolPartById.get(toolCallId);
                if (existingPart) {
                  existingPart.state = "output-available";
                  existingPart.output = outputPayload;
                } else {
                  persistedParts.push({
                    type: "dynamic-tool",
                    toolCallId,
                    toolName: rawEvent.tool,
                    state: "output-available",
                    output: outputPayload,
                  });
                }
                break;
              }
              case "delta": {
                if (!rawEvent.text) break;
                if (ttftMs === undefined) {
                  ttftMs =
                    Math.round((performance.now() - turnStartedAt) * 100) / 100;
                }
                if (!activeTextId) {
                  activeTextId = `text_${++textSeq}`;
                  writer.write({ type: "text-start", id: activeTextId });
                  activeTextPart = { type: "text", text: "" };
                  persistedParts.push(activeTextPart);
                }
                writer.write({
                  type: "text-delta",
                  id: activeTextId,
                  delta: rawEvent.text,
                });
                if (activeTextPart) {
                  activeTextPart.text += rawEvent.text;
                }
                plainTextBuffer += rawEvent.text;
                wroteAnyText = true;
                break;
              }
              case "citations": {
                emitCitations(rawEvent.citations.map(mapCitation));
                break;
              }
              case "done": {
                resolvedMode = rawEvent.mode;
                latencyMs =
                  rawEvent.latencyMs ??
                  Math.round((performance.now() - turnStartedAt) * 100) / 100;
                ttftMs = rawEvent.ttftMs ?? ttftMs;
                inputTokens = rawEvent.inputTokens;
                outputTokens = rawEvent.outputTokens;
                wasAborted =
                  wasAborted ||
                  Boolean(rawEvent.aborted) ||
                  abortController.signal.aborted;

                if (!wasAborted && !wroteAnyText && rawEvent.answer.trim()) {
                  activeTextId = `text_${++textSeq}`;
                  writer.write({ type: "text-start", id: activeTextId });
                  writer.write({
                    type: "text-delta",
                    id: activeTextId,
                    delta: rawEvent.answer,
                  });
                  persistedParts.push({ type: "text", text: rawEvent.answer });
                  plainTextBuffer += rawEvent.answer;
                }
                closeTextBlock();
                const mappedCitations = rawEvent.citations.map(mapCitation);
                if (!emittedCitations && mappedCitations.length > 0) {
                  emitCitations(mappedCitations);
                }
                const metaData: ChatMetaDataPart = {
                  mode: rawEvent.mode,
                  latencyMs,
                  ...(ttftMs !== undefined ? { ttftMs } : {}),
                  ...(inputTokens !== undefined ? { inputTokens } : {}),
                  ...(outputTokens !== undefined ? { outputTokens } : {}),
                  ...(traceId ? { traceId } : {}),
                  aborted: wasAborted,
                };
                persistedParts.push({ type: "data-meta", data: metaData });
                if (!abortController.signal.aborted) {
                  writer.write({ type: "data-meta", data: metaData });
                  writer.write({
                    type: "finish",
                    finishReason: wasAborted ? "other" : "stop",
                  });
                }
                break;
              }
            }
          }
        } catch (error) {
          if (abortController.signal.aborted) {
            wasAborted = true;
          } else {
            closeTextBlock();
            const message =
              error instanceof Error ? error.message : String(error);
            writer.write({ type: "error", errorText: message });
          }
        } finally {
          cleanup();
          const finalAborted = wasAborted || abortController.signal.aborted;
          const finalLatencyMs =
            latencyMs ??
            Math.round((performance.now() - turnStartedAt) * 100) / 100;
          if (
            plainTextBuffer.length > 0 ||
            persistedParts.length > 1 ||
            finalAborted
          ) {
            const meteredInput =
              inputTokens && inputTokens > 0
                ? inputTokens
                : Math.max(1, Math.ceil(question.length / 4));
            const meteredOutput =
              outputTokens && outputTokens > 0
                ? outputTokens
                : Math.ceil(plainTextBuffer.length / 4);
            void kbService.recordUsageBestEffort(
              turn.session.workspaceId,
              parsed.kbId ??
                (turn.session.kbIds.length === 1
                  ? turn.session.kbIds[0]
                  : null),
              "qa",
              meteredInput,
              meteredOutput,
              resolvedMode ?? "chat",
              { sessionId: turn.session.id },
            );
            await chatService
              .persistAssistantMessage({
                id: turn.assistantMessageId,
                sessionId: turn.session.id,
                parentMessageId: turn.userMessage.id,
                parts: persistedParts,
                plainText: plainTextBuffer,
                mode: resolvedMode,
                profileUsed: scopeProfile.profile,
                citations: latestCitations,
                inputTokens: inputTokens ?? null,
                outputTokens: outputTokens ?? null,
                latencyMs: finalLatencyMs,
                ttftMs: ttftMs ?? null,
                aborted: finalAborted,
                traceId: traceId ?? null,
              })
              .catch(() => undefined);
          }
        }
      },
    });

    return createUIMessageStreamResponse({ stream });
  });

  return routes;
}

function createLinkedAbortController(signal: AbortSignal) {
  const abortController = new AbortController();
  const onAbort = () => {
    abortController.abort(signal.reason);
  };
  if (signal.aborted) {
    abortController.abort(signal.reason);
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    abortController,
    cleanup: () => {
      signal.removeEventListener("abort", onAbort);
    },
  };
}

function mapCitation(citation: AgentCitation): KbCitation {
  return {
    ...(citation.index !== undefined ? { index: citation.index } : {}),
    kbId: citation.kbId,
    ...(citation.kbName ? { kbName: citation.kbName } : {}),
    ...(citation.kbMode ? { kbMode: citation.kbMode } : {}),
    page: citation.pagePath,
    ...(citation.sectionAnchor ? { section: citation.sectionAnchor } : {}),
    ...(citation.sectionHeading ? { heading: citation.sectionHeading } : {}),
    ref: citation.sectionAnchor
      ? `${citation.pagePath}#${citation.sectionAnchor}`
      : citation.pagePath,
    title: citation.title,
    ...(citation.excerpt ? { excerpt: citation.excerpt } : {}),
    ...(citation.trustStatus ? { trustStatus: citation.trustStatus } : {}),
    ...(citation.verifiedAt ? { verifiedAt: citation.verifiedAt } : {}),
    ...(citation.generatedAt ? { generatedAt: citation.generatedAt } : {}),
    ...(citation.sources ? { sources: citation.sources } : {}),
  };
}

function mapAgentStreamEvent(event: KbQaStreamEvent): KbAskStreamEvent {
  switch (event.type) {
    case "tool_call":
      return {
        type: "tool_call",
        tool: event.tool,
        input: toRecord(event.input),
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool: event.tool,
        summary: event.summary,
      };
    case "delta":
      return {
        type: "delta",
        text: event.text,
      };
    case "citations":
      return {
        type: "citations",
        citations: event.citations.map(mapCitation),
      };
    case "done":
      return {
        type: "done",
        answer: event.answer,
        citations: event.citations.map(mapCitation),
        mode: event.mode,
      };
  }
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return value === undefined ? {} : { value };
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
