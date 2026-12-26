import {
  AddWorkspaceMemberInputSchema,
  CreateApiKeyInputSchema,
  CreateKnowledgeBaseInputSchema,
  CreateWorkspaceInputSchema,
  UpdateWorkspaceMemberRoleInputSchema,
} from "@okf-kb/shared";
import { Hono } from "hono";
import { paginateItems, parsePaginationQuery } from "../lib/pagination.js";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

export function createWorkspaceRoutes(kbService: KbService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/workspaces", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "asc",
    });
    const all = await kbService.listWorkspaces(c.get("auth"));
    const { items: workspaces, pagination } = paginateItems(all, query, {
      filterText: (ws) => `${ws.name} ${ws.slug} ${ws.description ?? ""}`,
      sorters: {
        createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
        updatedAt: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
        name: (a, b) => a.name.localeCompare(b.name),
        slug: (a, b) => a.slug.localeCompare(b.slug),
      },
      defaultSortBy: "createdAt",
    });
    return c.json({ workspaces, pagination });
  });

  routes.post("/workspaces", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateWorkspaceInputSchema.parse(body);
    const workspace = await kbService.createWorkspace(c.get("auth"), parsed);
    return c.json({ workspace }, 201);
  });

  routes.get("/workspaces/:wsId", async (c) => {
    const data = await kbService.getWorkspaceWithMembers(
      c.get("auth"),
      c.req.param("wsId"),
    );
    return c.json(data);
  });

  routes.get("/workspaces/:wsId/overview", async (c) => {
    const overview = await kbService.getWorkspaceOverview(
      c.get("auth"),
      c.req.param("wsId"),
    );
    return c.json(overview);
  });

  routes.post("/workspaces/:wsId/members", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = AddWorkspaceMemberInputSchema.parse(body);
    const member = await kbService.addWorkspaceMember(
      c.get("auth"),
      c.req.param("wsId"),
      parsed,
    );
    return c.json({ member }, 201);
  });

  routes.patch("/workspaces/:wsId/members/:memberId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateWorkspaceMemberRoleInputSchema.parse(body);
    const member = await kbService.updateWorkspaceMemberRole(
      c.get("auth"),
      c.req.param("wsId"),
      c.req.param("memberId"),
      parsed.role,
    );
    return c.json({ member });
  });

  routes.delete("/workspaces/:wsId/members/:memberId", async (c) => {
    await kbService.removeWorkspaceMember(
      c.get("auth"),
      c.req.param("wsId"),
      c.req.param("memberId"),
    );
    return c.json({ deleted: true });
  });

  routes.get("/workspaces/:wsId/api-keys", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const all = await kbService.listApiKeys(c.get("auth"), c.req.param("wsId"));
    const { items: apiKeys, pagination } = paginateItems(all, query, {
      filterText: (key) => `${key.name} ${key.prefix} ${key.role}`,
      sorters: {
        createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
        name: (a, b) => a.name.localeCompare(b.name),
        role: (a, b) => a.role.localeCompare(b.role),
      },
      defaultSortBy: "createdAt",
    });
    return c.json({ apiKeys, pagination });
  });

  routes.post("/workspaces/:wsId/api-keys", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateApiKeyInputSchema.parse(body);
    const { apiKey, secretKey } = await kbService.createApiKey(
      c.get("auth"),
      c.req.param("wsId"),
      parsed,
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
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 50,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const result = await kbService.listAuditLogsPaginated(
      c.get("auth"),
      c.req.param("wsId"),
      query,
    );
    return c.json(result);
  });

  routes.get("/workspaces/:wsId/kbs", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const all = await kbService.listKnowledgeBases(
      c.get("auth"),
      c.req.param("wsId"),
    );
    const { items: kbs, pagination } = paginateItems(all, query, {
      filterText: (kb) =>
        `${kb.name} ${kb.slug} ${kb.description ?? ""} ${kb.mode}`,
      sorters: {
        createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
        updatedAt: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
        name: (a, b) => a.name.localeCompare(b.name),
        pageCount: (a, b) => (a.pageCount ?? 0) - (b.pageCount ?? 0),
      },
      defaultSortBy: "createdAt",
    });
    return c.json({ kbs, pagination });
  });

  routes.post("/workspaces/:wsId/kbs", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateKnowledgeBaseInputSchema.parse(body);
    const kb = await kbService.createKnowledgeBase(
      c.get("auth"),
      c.req.param("wsId"),
      parsed,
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
