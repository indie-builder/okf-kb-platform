import { Hono } from "hono";
import {
  AddWorkspaceMemberInputSchema,
  CreateApiKeyInputSchema,
  CreateKnowledgeBaseInputSchema,
  CreateWorkspaceInputSchema,
  UpdateWorkspaceMemberRoleInputSchema,
} from "@okf-kb/shared";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

export function createWorkspaceRoutes(kbService: KbService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/workspaces", async (c) => {
    const workspaces = await kbService.listWorkspaces(c.get("auth"));
    return c.json({ workspaces });
  });

  routes.post("/workspaces", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateWorkspaceInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid workspace payload", parsed.error.flatten());
    }
    const workspace = await kbService.createWorkspace(
      c.get("auth"),
      parsed.data,
    );
    return c.json({ workspace }, 201);
  });

  routes.get("/workspaces/:wsId", async (c) => {
    const data = await kbService.getWorkspaceWithMembers(
      c.get("auth"),
      c.req.param("wsId"),
    );
    return c.json(data);
  });

  routes.post("/workspaces/:wsId/members", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = AddWorkspaceMemberInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid member payload", parsed.error.flatten());
    }
    const member = await kbService.addWorkspaceMember(
      c.get("auth"),
      c.req.param("wsId"),
      parsed.data,
    );
    return c.json({ member }, 201);
  });

  routes.patch("/workspaces/:wsId/members/:memberId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateWorkspaceMemberRoleInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid role update payload", parsed.error.flatten());
    }
    const member = await kbService.updateWorkspaceMemberRole(
      c.get("auth"),
      c.req.param("wsId"),
      c.req.param("memberId"),
      parsed.data.role,
    );
    return c.json({ member });
  });

  routes.get("/workspaces/:wsId/api-keys", async (c) => {
    const apiKeys = await kbService.listApiKeys(
      c.get("auth"),
      c.req.param("wsId"),
    );
    return c.json({ apiKeys });
  });

  routes.post("/workspaces/:wsId/api-keys", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateApiKeyInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid API key payload", parsed.error.flatten());
    }
    const { apiKey, secretKey } = await kbService.createApiKey(
      c.get("auth"),
      c.req.param("wsId"),
      parsed.data,
    );
    return c.json({ apiKey, secretKey, key: secretKey }, 201);
  });

  routes.delete("/workspaces/:wsId/api-keys/:keyId", async (c) => {
    await kbService.revokeApiKey(
      c.get("auth"),
      c.req.param("wsId"),
      c.req.param("keyId"),
    );
    return c.json({ deleted: true });
  });

  routes.get("/workspaces/:wsId/audit-logs", async (c) => {
    const rawLimit = c.req.query("limit");
    const parsedLimit = rawLimit ? Number(rawLimit) : 50;
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
    const logs = await kbService.listAuditLogs(
      c.get("auth"),
      c.req.param("wsId"),
      limit,
    );
    return c.json({ logs });
  });

  routes.get("/workspaces/:wsId/kbs", async (c) => {
    const kbs = await kbService.listKnowledgeBases(
      c.get("auth"),
      c.req.param("wsId"),
    );
    return c.json({ kbs });
  });

  routes.post("/workspaces/:wsId/kbs", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateKnowledgeBaseInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest(
        "Invalid knowledge base payload",
        parsed.error.flatten(),
      );
    }
    const kb = await kbService.createKnowledgeBase(
      c.get("auth"),
      c.req.param("wsId"),
      parsed.data,
    );
    return c.json({ kb }, 201);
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
