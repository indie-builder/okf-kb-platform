import * as S from "@okf-kb/shared";
import type { SyncService } from "../services/sync-service.js";
import { bind, createRouter, pag, pq } from "./helpers.js";

export function createWebhookRoutes(s: SyncService) {
  const r = createRouter();
  r.post("/webhooks/sync/:connId", async (c) => {
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    const res = await s.handleWebhook(c.req.param("connId"), {
      rawBody,
      headers: c.req.raw.headers,
    });
    return c.json(res.body, res.status);
  });
  return r;
}

export function createSyncRoutes(s: SyncService) {
  const r = createRouter();
  const { g, p, d: del, pj, oj, pa } = bind(r, "/kbs/:kbId/sync-connections");
  const B = S.BrowseSyncResourcesInputSchema;
  r.get("/connectors/plugins", (c) => c.json({ plugins: s.listPlugins() }));
  g("", async (a, id, _, c) => {
    const all = await s.listConnections(a, id);
    return pag(
      c,
      all,
      "connections|id name type status|createdAt updatedAt name type",
    );
  });
  pj("", S.CreateSyncConnectionInputSchema, s.createConnection.bind(s), [
    201,
    "connection",
  ]);
  pj("/test", S.TestSyncConnectionInputSchema, s.testConnectionAdHoc.bind(s));
  pj("/browse", B, s.browseResourcesAdHoc.bind(s), "items");
  const U = S.UpdateSyncConnectionInputSchema;
  pa(
    "/:connId",
    U,
    (a, id, x, cid) => s.updateConnection(a, id, cid, x),
    "connection",
  );
  del("/:connId", s.deleteConnection.bind(s));
  p("/:connId/test", s.testConnectionById.bind(s));
  oj(
    "/:connId/browse",
    B,
    (a, id, x, cid) => s.browseResourcesById(a, id, cid, x.parentId),
    "items",
  );
  oj("/:connId/run", S.TriggerSyncRunInputSchema, (a, id, x, cid) =>
    s.runSync(a, id, cid, { syncMode: x.syncMode, trigger: "manual" }),
  );
  g("/:connId/logs", (a, id, cid, c) =>
    s.listRunLogsPaginated(a, id, cid, pq(c, { sortBy: "startedAt" })),
  );
  const ws = bind(r, "/workspaces/:wsId/sync");
  ws.pj(
    "/provision",
    S.ProvisionExternalKbInputSchema,
    async (a, wsId, inp, _, c) => {
      const res = await s.provisionFromExternal(a, wsId, inp);
      return c.json(res, res.deduplicated ? 200 : 202);
    },
  );
  ws.g("/operations", (a, wsId, _, c) => {
    const kbId = c.req.query("kbId")?.trim() || undefined;
    const connectionId = c.req.query("connectionId")?.trim() || undefined;
    const q = pq(c, { sortBy: "createdAt", sortOrder: "desc" });
    return s.listProvisioningOperations(a, wsId, {
      ...q,
      ...(kbId ? { kbId } : {}),
      ...(connectionId ? { connectionId } : {}),
    });
  });
  ws.g(
    "/operations/:opId",
    (a, wsId, opId) => s.getProvisioningOperation(a, wsId, opId),
    "operation",
  );
  return r;
}
