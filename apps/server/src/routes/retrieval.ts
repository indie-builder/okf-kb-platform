import {
  type KbCitation as AgentCitation,
  type KbQaStreamEvent,
  streamKbQaAgent,
} from "@okf-kb/agent-runtime";
import {
  type KbAskMessage,
  KbAskMessageSchema,
  type KbAskStreamEvent,
  type KbCitation,
  KbReadRequestSchema,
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
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

type OkfChatUIMessage = UIMessage<
  never,
  {
    citations: { citations: KbCitation[] };
    meta: { mode: "claude-agent-sdk" | "extractive-fallback" };
  }
>;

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
  messages: z.array(ChatMessageSchema).min(1),
  workspaceId: z.string().min(1).optional(),
  kbId: z.string().min(1).optional(),
  kbIds: z.array(z.string().min(1)).optional(),
  mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
  maxTurns: z.number().int().min(1).max(20).optional(),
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
  mode: z.enum(["bm25", "exact"]).optional(),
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

export function createRetrievalRoutes(kbService: KbService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/jobs/:jobId", async (c) => {
    const job = await kbService.getCompileJob(
      c.get("auth"),
      c.req.param("jobId"),
    );
    return c.json({ job });
  });

  routes.post("/search", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpSearchBodySchema.parse(body);
    const response = await kbService.search(c.get("auth"), parsed);
    return c.json(response);
  });

  routes.post("/read", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = KbReadRequestSchema.parse(body);
    const response = await kbService.readSections(c.get("auth"), parsed);
    return c.json(response);
  });

  routes.post("/ask", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpAskBodySchema.parse(body);

    const auth = c.get("auth");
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
      const result = await kbService.runAsk(auth, askParams);
      return c.json(result);
    }

    // Validate target KB permissions before opening the SSE stream
    if (askParams.kbId) {
      await kbService.requireKnowledgeBase(auth, askParams.kbId, "viewer");
    }
    if (askParams.kbIds) {
      for (const id of askParams.kbIds) {
        await kbService.requireKnowledgeBase(auth, id, "viewer");
      }
    }

    const ports = kbService.buildQaSearchPort(auth, {
      workspaceId: askParams.workspaceId,
      kbId: askParams.kbId,
      kbIds: askParams.kbIds,
    });
    const { abortController, cleanup } = createLinkedAbortController(
      c.req.raw.signal,
    );

    const encoder = new TextEncoder();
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
            abortController,
          })) {
            if (abortController.signal.aborted || streamClosed) break;
            const event = mapAgentStreamEvent(rawEvent);
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          }
        } catch (error) {
          if (!abortController.signal.aborted && !streamClosed) {
            const message =
              error instanceof Error ? error.message : String(error);
            controller.enqueue(
              encoder.encode(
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

    const auth = c.get("auth");
    if (parsed.kbId) {
      await kbService.requireKnowledgeBase(auth, parsed.kbId, "viewer");
    }
    if (parsed.kbIds) {
      for (const id of parsed.kbIds) {
        await kbService.requireKnowledgeBase(auth, id, "viewer");
      }
    }

    const askParams = {
      workspaceId: parsed.workspaceId,
      kbId: parsed.kbId,
      kbIds: parsed.kbIds,
      question,
      maxTurns: parsed.maxTurns,
      mode: parsed.mode,
      history,
    };

    const ports = kbService.buildQaSearchPort(auth, {
      workspaceId: askParams.workspaceId,
      kbId: askParams.kbId,
      kbIds: askParams.kbIds,
    });
    const { abortController, cleanup } = createLinkedAbortController(
      c.req.raw.signal,
    );

    const stream = createUIMessageStream<OkfChatUIMessage>({
      execute: async ({ writer }) => {
        let activeTextId: string | null = null;
        let textSeq = 0;
        let toolSeq = 0;
        let wroteAnyText = false;
        let emittedCitations = false;
        const pendingToolCalls = new Map<string, string[]>();

        const closeTextBlock = () => {
          if (!activeTextId) return;
          writer.write({ type: "text-end", id: activeTextId });
          activeTextId = null;
        };

        const emitCitations = (citations: KbCitation[]) => {
          emittedCitations = true;
          writer.write({
            type: "data-citations",
            data: { citations },
          });
          for (const citation of citations) {
            writer.write({
              type: "source-document",
              sourceId: `${citation.kbId ?? "kb"}:${citation.ref}`,
              mediaType: "text/markdown",
              title: citation.title || citation.ref,
              filename: citation.page,
            });
          }
        };

        writer.write({ type: "start" });

        try {
          for await (const rawEvent of streamKbQaAgent({
            question: askParams.question,
            ports,
            kbId: askParams.kbId,
            kbIds: askParams.kbIds,
            history: askParams.history,
            maxTurns: askParams.maxTurns,
            mode: askParams.mode ?? "auto",
            abortController,
          })) {
            if (abortController.signal.aborted) break;
            const event = mapAgentStreamEvent(rawEvent);
            switch (event.type) {
              case "tool_call": {
                closeTextBlock();
                const toolCallId = `call_${++toolSeq}`;
                const stack = pendingToolCalls.get(event.tool) ?? [];
                stack.push(toolCallId);
                pendingToolCalls.set(event.tool, stack);
                writer.write({
                  type: "tool-input-available",
                  toolCallId,
                  toolName: event.tool,
                  input: event.input,
                  dynamic: true,
                });
                break;
              }
              case "tool_result": {
                const stack = pendingToolCalls.get(event.tool);
                const toolCallId = stack?.shift() ?? `call_${++toolSeq}`;
                writer.write({
                  type: "tool-output-available",
                  toolCallId,
                  output: { summary: event.summary },
                  dynamic: true,
                });
                break;
              }
              case "delta": {
                if (!event.text) break;
                if (!activeTextId) {
                  activeTextId = `text_${++textSeq}`;
                  writer.write({ type: "text-start", id: activeTextId });
                }
                writer.write({
                  type: "text-delta",
                  id: activeTextId,
                  delta: event.text,
                });
                wroteAnyText = true;
                break;
              }
              case "citations": {
                emitCitations(event.citations);
                break;
              }
              case "done": {
                if (!wroteAnyText && event.answer.trim()) {
                  activeTextId = `text_${++textSeq}`;
                  writer.write({ type: "text-start", id: activeTextId });
                  writer.write({
                    type: "text-delta",
                    id: activeTextId,
                    delta: event.answer,
                  });
                }
                closeTextBlock();
                if (!emittedCitations && event.citations.length > 0) {
                  emitCitations(event.citations);
                }
                writer.write({
                  type: "data-meta",
                  data: { mode: event.mode },
                });
                writer.write({ type: "finish", finishReason: "stop" });
                break;
              }
              case "error": {
                closeTextBlock();
                writer.write({ type: "error", errorText: event.message });
                break;
              }
            }
          }
        } catch (error) {
          if (!abortController.signal.aborted) {
            closeTextBlock();
            const message =
              error instanceof Error ? error.message : String(error);
            writer.write({ type: "error", errorText: message });
          }
        } finally {
          cleanup();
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
    kbId: citation.kbId,
    page: citation.pagePath,
    ...(citation.sectionAnchor ? { section: citation.sectionAnchor } : {}),
    ref: citation.sectionAnchor
      ? `${citation.pagePath}#${citation.sectionAnchor}`
      : citation.pagePath,
    title: citation.title,
    ...(citation.excerpt ? { excerpt: citation.excerpt } : {}),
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
