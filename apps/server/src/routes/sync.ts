import {
  BrowseSyncResourcesInputSchema,
  CreateSyncConnectionInputSchema,
  TestSyncConnectionInputSchema,
  TriggerSyncRunInputSchema,
  UpdateSyncConnectionInputSchema,
} from "@okf-kb/shared";
import { Hono } from "hono";
import { paginateItems, parsePaginationQuery } from "../lib/pagination.js";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { SyncService } from "../services/sync-service.js";

export function createWebhookRoutes(syncService: SyncService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/webhooks/sync/:connId", async (c) => {
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    const result = await syncService.handleWebhook(c.req.param("connId"), {
      rawBody,
      headers: c.req.raw.headers,
    });
    return c.json(result.body, result.status);
  });

  return routes;
}

export function createSyncRoutes(syncService: SyncService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/connectors/plugins", (c) => {
    return c.json({ plugins: syncService.listPlugins() });
  });

  routes.get("/kbs/:kbId/sync-connections", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const all = await syncService.listConnections(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
    );
    const { items: connections, pagination } = paginateItems(all, query, {
      filterText: (conn) => `${conn.name} ${conn.type} ${conn.status}`,
      sorters: {
        createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
        updatedAt: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
        name: (a, b) => a.name.localeCompare(b.name),
        type: (a, b) => a.type.localeCompare(b.type),
      },
      defaultSortBy: "createdAt",
    });
    return c.json({ connections, pagination });
  });

  routes.post("/kbs/:kbId/sync-connections", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateSyncConnectionInputSchema.parse(body);
    const connection = await syncService.createConnection(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json({ connection }, 201);
  });

  routes.post("/kbs/:kbId/sync-connections/test", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = TestSyncConnectionInputSchema.parse(body);
    const result = await syncService.testConnectionAdHoc(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/sync-connections/browse", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = BrowseSyncResourcesInputSchema.parse(body);
    const items = await syncService.browseResourcesAdHoc(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json({ items });
  });

  routes.patch("/kbs/:kbId/sync-connections/:connId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateSyncConnectionInputSchema.parse(body);
    const connection = await syncService.updateConnection(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
      parsed,
    );
    return c.json({ connection });
  });

  routes.delete("/kbs/:kbId/sync-connections/:connId", async (c) => {
    await syncService.deleteConnection(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
    );
    return c.json({ deleted: true });
  });

  routes.post("/kbs/:kbId/sync-connections/:connId/test", async (c) => {
    const result = await syncService.testConnectionById(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/sync-connections/:connId/browse", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = BrowseSyncResourcesInputSchema.parse(body);
    const items = await syncService.browseResourcesById(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
      parsed.parentId,
    );
    return c.json({ items });
  });

  routes.post("/kbs/:kbId/sync-connections/:connId/run", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = TriggerSyncRunInputSchema.parse(body);
    const result = await syncService.runSync(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
      parsed,
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/sync-connections/:connId/logs", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "startedAt",
      sortOrder: "desc",
    });
    const result = await syncService.listRunLogsPaginated(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("connId"),
      query,
    );
    return c.json(result);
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
  const raw = await request.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
