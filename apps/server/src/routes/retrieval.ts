import { Hono } from "hono";
import { z } from "zod";
import {
  KbAskMessageSchema,
  KbReadRequestSchema,
  RETRIEVAL_LIMITS,
} from "@okf-kb/shared";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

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
  mode: z.enum(["hybrid", "lexical", "semantic", "bm25", "vector"]).optional(),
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
    const parsed = HttpSearchBodySchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid search request", parsed.error.flatten());
    }
    const response = await kbService.search(c.get("auth"), parsed.data);
    return c.json(response);
  });

  routes.post("/read", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = KbReadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid read request", parsed.error.flatten());
    }
    const response = await kbService.readSections(c.get("auth"), parsed.data);
    return c.json(response);
  });

  routes.post("/ask", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = HttpAskBodySchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid ask request", parsed.error.flatten());
    }

    const auth = c.get("auth");
    const acceptHeader = (c.req.header("accept") ?? "").toLowerCase();
    const wantsStream =
      parsed.data.stream === true ||
      (parsed.data.stream !== false &&
        acceptHeader.includes("text/event-stream"));

    const askParams = {
      workspaceId: parsed.data.workspaceId,
      kbId: parsed.data.kbId,
      kbIds: parsed.data.kbIds,
      question: parsed.data.question,
      maxTurns: parsed.data.maxTurns,
      mode: parsed.data.mode,
      history: parsed.data.conversationHistory ?? parsed.data.history,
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

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of kbService.streamAsk(auth, askParams)) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ type: "error", message })}\n\n`,
            ),
          );
        } finally {
          controller.close();
        }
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

  return routes;
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
