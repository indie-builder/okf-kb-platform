import type { SyncService } from "../services/sync-service.js";
import { createRouter } from "./helpers.js";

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
