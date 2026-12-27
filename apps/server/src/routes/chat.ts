import {
  ChatFeedbackRatingSchema,
  ChatGovernanceStatusSchema,
  CreateChatSessionInputSchema,
  ImportChatSessionsInputSchema,
  ShareChatSessionInputSchema,
  SubmitChatFeedbackInputSchema,
  UpdateChatFeedbackGovernanceInputSchema,
  UpdateChatSessionInputSchema,
} from "@okf-kb/shared";
import { Hono } from "hono";
import { parsePaginationQuery } from "../lib/pagination.js";
import type { AppVariables } from "../services/auth.js";
import type { ChatService } from "../services/chat-service.js";
import { badRequest } from "../services/errors.js";

export function createChatRoutes(chatService: ChatService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/workspaces/:wsId/chat/sessions", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 30,
      sortBy: "lastMessageAt",
      sortOrder: "desc",
    });
    const kbId = c.req.query("kbId")?.trim() || undefined;
    const result = await chatService.listSessions(
      c.get("principal") ?? c.get("auth"),
      c.req.param("wsId"),
      query,
      kbId,
    );
    return c.json(result);
  });

  routes.post("/workspaces/:wsId/chat/sessions", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = CreateChatSessionInputSchema.parse(body ?? {});
    const session = await chatService.createSession(
      c.get("principal") ?? c.get("auth"),
      c.req.param("wsId"),
      parsed,
    );
    return c.json({ session }, 201);
  });

  routes.post("/workspaces/:wsId/chat/sessions/import", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = ImportChatSessionsInputSchema.parse(body);
    const result = await chatService.importSessions(
      c.get("principal") ?? c.get("auth"),
      c.req.param("wsId"),
      parsed,
    );
    return c.json(result, 201);
  });

  routes.get("/chat/sessions/:sessionId", async (c) => {
    const result = await chatService.getSessionDetail(
      c.get("principal") ?? c.get("auth"),
      c.req.param("sessionId"),
    );
    return c.json(result);
  });

  routes.patch("/chat/sessions/:sessionId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateChatSessionInputSchema.parse(body);
    const session = await chatService.updateSession(
      c.get("principal") ?? c.get("auth"),
      c.req.param("sessionId"),
      parsed,
    );
    return c.json({ session });
  });

  routes.delete("/chat/sessions/:sessionId", async (c) => {
    await chatService.deleteSession(
      c.get("principal") ?? c.get("auth"),
      c.req.param("sessionId"),
    );
    return c.json({ deleted: true });
  });

  routes.post("/chat/sessions/:sessionId/share", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = ShareChatSessionInputSchema.parse(body ?? {});
    const result = await chatService.shareSession(
      c.get("principal") ?? c.get("auth"),
      c.req.param("sessionId"),
      parsed,
    );
    return c.json(result, 201);
  });

  routes.delete("/chat/sessions/:sessionId/share", async (c) => {
    await chatService.revokeSessionShare(
      c.get("principal") ?? c.get("auth"),
      c.req.param("sessionId"),
    );
    return c.json({ revoked: true });
  });

  routes.get("/chat/shared/:shareToken", async (c) => {
    const result = await chatService.getSharedSession(
      c.get("principal") ?? c.get("auth"),
      c.req.param("shareToken"),
    );
    return c.json(result);
  });

  routes.post("/chat/messages/:messageId/feedback", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = SubmitChatFeedbackInputSchema.parse(body);
    const feedback = await chatService.submitMessageFeedback(
      c.get("principal") ?? c.get("auth"),
      c.req.param("messageId"),
      parsed,
    );
    return c.json({ feedback }, 201);
  });

  routes.get("/kbs/:kbId/feedback", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const rawStatus = c.req.query("status")?.trim();
    const rawRating = c.req.query("rating")?.trim();
    const status = rawStatus
      ? ChatGovernanceStatusSchema.parse(rawStatus)
      : undefined;
    const rating = rawRating
      ? ChatFeedbackRatingSchema.parse(rawRating)
      : undefined;
    const result = await chatService.listKbFeedback(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      query,
      { status, rating },
    );
    return c.json(result);
  });

  routes.patch("/kbs/:kbId/feedback/:feedbackId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateChatFeedbackGovernanceInputSchema.parse(body);
    const feedback = await chatService.updateKbFeedbackGovernance(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("feedbackId"),
      parsed,
    );
    return c.json({ feedback });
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

async function parseOptionalJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
