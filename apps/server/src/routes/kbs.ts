import * as S from "@okf-kb/shared";
import { z } from "zod";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";
import * as H from "./helpers.js";

const SourceBody = z.object({
  type: S.DataSourceTypeSchema.default("upload"),
  name: z.string().min(1).max(255).optional(),
  uri: z.string().min(1).max(2048).optional(),
  url: z.string().min(1).max(2048).optional(),
  repoUrl: z.string().min(1).max(2048).optional(),
  filename: z.string().min(1).max(512).optional(),
  content: z.string().optional(),
  contentBase64: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export function createKbRoutes(s: KbService) {
  const r = H.createRouter();
  const cached = (
    path: string,
    ep: string,
    load: (kb: S.KnowledgeBase, c: H.Ctx) => Promise<unknown>,
    keyed = false,
  ) =>
    r.get(`/kbs/:kbId${path}`, async (c) => {
      const actor = c.get("principal") ?? c.get("auth");
      const kbId = c.req.param("kbId");
      const qk = keyed ? new URL(c.req.url).search : undefined;
      const { kb, versionTag, etag } = await s.computeKbEtag(
        actor,
        kbId,
        ...(qk !== undefined ? [ep, qk] : [ep]),
      );
      const hit = H.checkEtag(c, etag);
      if (hit) return hit;
      const bytes = await s.getOrSetJsonBytes(
        ep,
        kb.id,
        versionTag,
        qk ?? "",
        () => load(kb, c),
      );
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(bytes, 200);
    });

  const pgSpec = "pages|path title type description tags|path title type";
  cached(
    "/pages",
    "pages",
    async (kb, c) =>
      H.pag(c, await s.listPagesForKb(kb), pgSpec, { sortOrder: "asc" }),
    true,
  );

  cached(
    "/graph",
    "graph",
    async (kb, c) => {
      const graph = await s.getGraphForKb(kb);
      return c.req.query("view") === "links"
        ? {
            nodes: graph.nodes.map(({ id, title, links, backlinks }) => ({
              id,
              title,
              links,
              backlinks,
            })),
          }
        : graph;
    },
    true,
  );

  cached("/lint", "lint", (kb) => s.lintKnowledgeBaseForKb(kb));

  r.post("/kbs/:kbId/sources", async (c) => {
    const actor = c.get("principal") ?? c.get("auth");
    const kbId = c.req.param("kbId");
    if (
      (c.req.header("content-type") ?? "")
        .toLowerCase()
        .includes("multipart/form-data")
    ) {
      const fd = await c.req.raw.formData();
      const file = fd.get("file");
      if (!(file instanceof File))
        throw badRequest("Multipart upload requires a 'file' field.");
      const nf = fd.get("name");
      const name =
        typeof nf === "string" && nf.trim()
          ? nf.trim()
          : file.name || "uploaded-document.txt";
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const source = await s.ingestSource(actor, kbId, {
        type: "upload",
        name,
        filename: file.name || name,
        rawBytes,
        mimeType: file.type || undefined,
      });
      return c.json({ source }, 201);
    }
    const d = await H.parseBody(c, SourceBody);
    const uri = d.uri ?? d.url ?? d.repoUrl;
    const name = d.name ?? d.filename ?? uri ?? `source-${Date.now()}`;
    const source = await s.ingestSource(actor, kbId, { ...d, name, uri });
    return c.json({ source }, 201);
  });

  r.get("/kbs/:kbId/export/viz", async (c) => {
    const actor = c.get("principal") ?? c.get("auth");
    const kbId = c.req.param("kbId");
    const { html, cspHeader, filename } = await s.exportOkfViz(actor, kbId);
    c.header("Content-Type", "text/html; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", cspHeader);
    c.header("Cache-Control", "private, no-store");
    return c.body(html, 200);
  });

  return r;
}
