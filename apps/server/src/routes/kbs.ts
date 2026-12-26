import { Hono } from "hono";
import { z } from "zod";
import {
  CompileJobTypeSchema,
  DataSourceTypeSchema,
  UpdateKnowledgeBaseInputSchema,
  UpsertOkfPageInputSchema,
} from "@okf-kb/shared";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

const RollbackBodySchema = z
  .object({
    path: z.string().min(1).max(1000),
    revisionSha: z.string().min(1).optional(),
    targetSha: z.string().min(1).optional(),
    message: z.string().min(1).max(500).optional(),
    commitMessage: z.string().min(1).max(500).optional(),
    authorName: z.string().min(1).max(120).optional(),
    authorEmail: z.string().email().optional(),
  })
  .refine((data) => Boolean(data.revisionSha || data.targetSha), {
    message: "Either revisionSha or targetSha is required.",
  });

const JsonSourceBodySchema = z.object({
  type: DataSourceTypeSchema.default("upload"),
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

const CompileBodySchema = z.object({
  type: CompileJobTypeSchema.optional(),
  mode: z.enum(["full", "incremental", "init", "update"]).optional(),
  force: z.boolean().optional(),
  language: z.string().min(1).max(32).optional(),
  compilerMode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
  instructions: z.string().max(4000).optional(),
  maxPages: z.number().int().min(1).max(100).optional(),
});

export function createKbRoutes(kbService: KbService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/kbs/:kbId", async (c) => {
    const kb = await kbService.requireKnowledgeBase(
      c.get("auth"),
      c.req.param("kbId"),
      "viewer",
    );
    return c.json({ kb });
  });

  routes.patch("/kbs/:kbId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateKnowledgeBaseInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid KB update payload", parsed.error.flatten());
    }
    const kb = await kbService.updateKnowledgeBase(
      c.get("auth"),
      c.req.param("kbId"),
      parsed.data,
    );
    return c.json({ kb });
  });

  routes.delete("/kbs/:kbId", async (c) => {
    await kbService.deleteKnowledgeBase(c.get("auth"), c.req.param("kbId"));
    return c.json({ deleted: true });
  });

  // --- OKF Pages ---

  routes.get("/kbs/:kbId/pages", async (c) => {
    const pages = await kbService.listPages(c.get("auth"), c.req.param("kbId"));
    return c.json({ pages });
  });

  routes.get("/kbs/:kbId/pages/content", async (c) => {
    const pagePath = c.req.query("path");
    if (!pagePath) {
      throw badRequest("Query parameter 'path' is required.");
    }
    const result = await kbService.getPageContent(
      c.get("auth"),
      c.req.param("kbId"),
      pagePath,
    );
    return c.json(result);
  });

  routes.put("/kbs/:kbId/pages/content", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpsertOkfPageInputSchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid page content payload", parsed.error.flatten());
    }
    const result = await kbService.upsertPageContent(
      c.get("auth"),
      c.req.param("kbId"),
      parsed.data,
    );
    return c.json(result);
  });

  routes.delete("/kbs/:kbId/pages/content", async (c) => {
    const pagePath = c.req.query("path");
    if (!pagePath) {
      throw badRequest("Query parameter 'path' is required.");
    }
    await kbService.deletePageContent(
      c.get("auth"),
      c.req.param("kbId"),
      pagePath,
    );
    return c.json({ deleted: true });
  });

  routes.get("/kbs/:kbId/pages/history", async (c) => {
    const pagePath = c.req.query("path");
    const rawLimit = c.req.query("limit");
    const limit = rawLimit ? Number(rawLimit) : 50;
    const revisions = await kbService.getPageHistory(
      c.get("auth"),
      c.req.param("kbId"),
      pagePath || undefined,
      Number.isFinite(limit) ? limit : 50,
    );
    return c.json({ revisions });
  });

  routes.get("/kbs/:kbId/pages/diff", async (c) => {
    const pagePath = c.req.query("path");
    const fromSha = c.req.query("from");
    const toSha = c.req.query("to") || "HEAD";
    if (!pagePath || !fromSha) {
      throw badRequest("Query parameters 'path' and 'from' are required.");
    }
    const diff = await kbService.getPageDiff(
      c.get("auth"),
      c.req.param("kbId"),
      pagePath,
      fromSha,
      toSha,
    );
    return c.json({ diff });
  });

  routes.post("/kbs/:kbId/pages/rollback", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = RollbackBodySchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid rollback payload", parsed.error.flatten());
    }
    const sha = parsed.data.revisionSha ?? parsed.data.targetSha ?? "";
    const page = await kbService.rollbackPage(
      c.get("auth"),
      c.req.param("kbId"),
      {
        path: parsed.data.path,
        revisionSha: sha,
        message: parsed.data.message ?? parsed.data.commitMessage,
        authorName: parsed.data.authorName,
        authorEmail: parsed.data.authorEmail,
      },
    );
    return c.json({ page });
  });

  routes.get("/kbs/:kbId/graph", async (c) => {
    const graph = await kbService.getGraph(c.get("auth"), c.req.param("kbId"));
    return c.json(graph);
  });

  routes.get("/kbs/:kbId/export/okf", async (c) => {
    const bundle = await kbService.exportOkfBundle(
      c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json(bundle);
  });

  routes.get("/kbs/:kbId/claims", async (c) => {
    const claims = await kbService.getClaims(
      c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json(claims);
  });

  // --- Data Sources & Compile Jobs ---

  routes.get("/kbs/:kbId/sources", async (c) => {
    const sources = await kbService.listSources(
      c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json({ sources });
  });

  routes.post("/kbs/:kbId/sources", async (c) => {
    const kbId = c.req.param("kbId");
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.raw.formData();
      const fileEntry = formData.get("file");
      if (!(fileEntry instanceof File)) {
        throw badRequest("Multipart upload requires a 'file' field.");
      }
      const nameField = formData.get("name");
      const name =
        typeof nameField === "string" && nameField.trim().length > 0
          ? nameField.trim()
          : fileEntry.name || "uploaded-document.txt";
      const rawBytes = new Uint8Array(await fileEntry.arrayBuffer());
      const source = await kbService.ingestSource(c.get("auth"), kbId, {
        type: "upload",
        name,
        filename: fileEntry.name || name,
        rawBytes,
        mimeType: fileEntry.type || undefined,
      });
      return c.json({ source }, 201);
    }

    const body = await parseJsonBody(c.req.raw);
    const parsed = JsonSourceBodySchema.safeParse(body);
    if (!parsed.success) {
      throw badRequest("Invalid source payload", parsed.error.flatten());
    }
    const uri = parsed.data.uri ?? parsed.data.url ?? parsed.data.repoUrl;
    const name =
      parsed.data.name ?? parsed.data.filename ?? uri ?? `source-${Date.now()}`;

    const source = await kbService.ingestSource(c.get("auth"), kbId, {
      type: parsed.data.type,
      name,
      uri,
      filename: parsed.data.filename,
      content: parsed.data.content,
      contentBase64: parsed.data.contentBase64,
      mimeType: parsed.data.mimeType,
      config: parsed.data.config,
    });
    return c.json({ source }, 201);
  });

  routes.post("/kbs/:kbId/sources/:sourceId/sync", async (c) => {
    const result = await kbService.syncSource(
      c.get("auth"),
      c.req.param("kbId"),
      c.req.param("sourceId"),
    );
    return c.json(result);
  });

  routes.delete("/kbs/:kbId/sources/:sourceId", async (c) => {
    await kbService.deleteSource(
      c.get("auth"),
      c.req.param("kbId"),
      c.req.param("sourceId"),
    );
    return c.json({ deleted: true });
  });

  routes.post("/kbs/:kbId/compile", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = CompileBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw badRequest(
        "Invalid compile request payload",
        parsed.error.flatten(),
      );
    }
    const job = await kbService.triggerCompile(
      c.get("auth"),
      c.req.param("kbId"),
      parsed.data,
    );
    return c.json({ job }, 202);
  });

  routes.get("/kbs/:kbId/jobs", async (c) => {
    const jobs = await kbService.listCompileJobs(
      c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json({ jobs });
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
