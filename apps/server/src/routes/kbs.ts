import {
  CheckDiffRequestSchema,
  ClaimOperationSchema,
  CompileJobTypeSchema,
  CreateKbFaqInputSchema,
  CreateProposalInputSchema,
  DataSourceTypeSchema,
  ImportOkfBundleInputSchema,
  MoveOkfPageInputSchema,
  ReviewProposalInputSchema,
  UpdateKbFaqInputSchema,
  UpdateKnowledgeBaseInputSchema,
  UpsertOkfPageInputSchema,
} from "@okf-kb/shared";
import { Hono } from "hono";
import { z } from "zod";
import { matchesIfNoneMatch } from "../lib/cache.js";
import { paginateItems, parsePaginationQuery } from "../lib/pagination.js";
import type { AppVariables } from "../services/auth.js";
import { badRequest } from "../services/errors.js";
import {
  type KbService,
  PageVersionConflictError,
  ProposalRequiredError,
} from "../services/kb-service.js";

const UpsertPageBodySchema = UpsertOkfPageInputSchema.extend({
  force: z.boolean().optional(),
});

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
  sourceIds: z.array(z.string().min(1)).max(200).optional(),
  resumeJobId: z.string().min(1).optional(),
});

const VerifyPageBodySchema = z.object({
  path: z.string().min(1).max(1000),
  note: z.string().min(1).max(1000).optional(),
});

const PageClaimsBodySchema = z.object({
  path: z.string().min(1).max(1000),
  operations: z.array(ClaimOperationSchema).min(1),
});

const CheckDuplicateBodySchema = z.object({
  path: z.string().min(1).max(1000).optional(),
  title: z.string().trim().min(1).max(500),
  markdown: z.string(),
  threshold: z.number().min(0).max(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const CreateProposalBodySchema = CreateProposalInputSchema.extend({
  blockOnDlp: z.boolean().optional(),
});

const FactSweepBodySchema = z.object({
  targetPath: z.string().min(1).max(1000),
  staleClaim: z.string().min(1).max(2000),
  newFact: z.string().min(1).max(2000),
  applyAsProposals: z.boolean().optional(),
  summary: z.string().max(400).optional(),
});

const CreateFaqFromFeedbackBodySchema = z.object({
  feedbackId: z.string().trim().min(1),
  question: z.string().trim().min(1).max(2000).optional(),
  answer: z.string().trim().min(1).max(50000),
  similarQuestions: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .optional(),
  sourcePage: z.string().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  resolveFeedback: z.boolean().optional(),
});

export function createKbRoutes(kbService: KbService) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/kbs/:kbId", async (c) => {
    const { kb } = await kbService.requireKbPermission(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      "kb:read",
    );
    return c.json({ kb });
  });

  routes.get("/kbs/:kbId/qa-profile", async (c) => {
    const profile = await kbService.getKbQaProfile(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json(profile);
  });

  routes.patch("/kbs/:kbId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateKnowledgeBaseInputSchema.parse(body);
    const kb = await kbService.updateKnowledgeBase(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json({ kb });
  });

  routes.delete("/kbs/:kbId", async (c) => {
    await kbService.deleteKnowledgeBase(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json({ deleted: true });
  });

  routes.get("/kbs/:kbId/pages", async (c) => {
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "path",
      sortOrder: "asc",
    });
    const rawSearch = new URL(c.req.url).search;
    const { kb, versionTag, etag } = await kbService.computeKbEtag(
      actor,
      kbId,
      "pages",
      rawSearch,
    );
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    const bytes = await kbService.getOrSetJsonBytes(
      "pages",
      kb.id,
      versionTag,
      rawSearch,
      async () => {
        const all = await kbService.listPagesForKb(kb);
        const { items: pages, pagination } = paginateItems(all, query, {
          filterText: (page) =>
            `${page.path} ${page.title} ${page.type} ${page.description ?? ""} ${page.tags.join(" ")}`,
          sorters: {
            path: (a, b) => a.path.localeCompare(b.path),
            title: (a, b) => a.title.localeCompare(b.title),
            type: (a, b) => a.type.localeCompare(b.type),
          },
          defaultSortBy: "path",
        });
        return { pages, pagination };
      },
    );
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(bytes, 200);
  });

  routes.get("/kbs/:kbId/pages/content", async (c) => {
    const pagePath = c.req.query("path");
    if (!pagePath) {
      throw badRequest("Query parameter 'path' is required.");
    }
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const { etag } = await kbService.computeKbEtag(
      actor,
      kbId,
      "page",
      pagePath,
    );
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }

    const result = await kbService.getPageContent(actor, kbId, pagePath);
    return c.json(result);
  });

  routes.put("/kbs/:kbId/pages/content", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpsertPageBodySchema.parse(body);
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const ifMatch = c.req.header("if-match");
    const force = parsed.force ?? c.req.query("force") === "true";
    try {
      const result = await kbService.upsertPageContent(actor, kbId, {
        ...parsed,
        force,
        ...(ifMatch !== undefined ? { ifMatch } : {}),
      });
      const { etag } = await kbService.computeKbEtag(
        actor,
        kbId,
        "page",
        result.page.path,
      );
      c.header("ETag", etag);
      return c.json(result);
    } catch (error) {
      if (error instanceof ProposalRequiredError) {
        const requestId = c.get("requestId");
        const traceId = c.get("traceId");
        return c.json(
          {
            error: {
              code: error.code,
              message: error.message,
              ...(requestId ? { requestId } : {}),
              ...(traceId ? { traceId } : {}),
            },
          },
          error.status,
        );
      }
      if (error instanceof PageVersionConflictError) {
        const requestId = c.get("requestId");
        const traceId = c.get("traceId");
        return c.json(
          {
            error: {
              code: "version_conflict",
              message: error.message,
              currentVersionHash: error.currentVersionHash,
              ...(requestId ? { requestId } : {}),
              ...(traceId ? { traceId } : {}),
            },
          },
          error.status,
        );
      }
      throw error;
    }
  });

  routes.post("/kbs/:kbId/pages/verify", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = VerifyPageBodySchema.parse(body);
    const result = await kbService.verifyPage(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/pages/claims", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = PageClaimsBodySchema.parse(body);
    const result = await kbService.applyPageClaims(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/pages/check-duplicate", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CheckDuplicateBodySchema.parse(body);
    const result = await kbService.checkDuplicatePages(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.delete("/kbs/:kbId/pages/content", async (c) => {
    const pagePath = c.req.query("path");
    if (!pagePath) {
      throw badRequest("Query parameter 'path' is required.");
    }
    await kbService.deletePageContent(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      pagePath,
    );
    return c.json({ deleted: true });
  });

  routes.post("/kbs/:kbId/pages/move", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = MoveOkfPageInputSchema.parse(body);
    const result = await kbService.movePage(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/pages/history", async (c) => {
    const pagePath = c.req.query("path");
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 50,
      sortBy: "committedAt",
      sortOrder: "desc",
    });
    const all = await kbService.getPageHistory(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      pagePath || undefined,
      500,
    );
    const { items: revisions, pagination } = paginateItems(all, query, {
      filterText: (rev) =>
        `${rev.sha} ${rev.message} ${rev.authorName} ${rev.pagePath ?? ""}`,
      sorters: {
        committedAt: (a, b) => a.committedAt.localeCompare(b.committedAt),
        authorName: (a, b) => a.authorName.localeCompare(b.authorName),
      },
      defaultSortBy: "committedAt",
    });
    return c.json({ revisions, pagination });
  });

  routes.get("/kbs/:kbId/pages/diff", async (c) => {
    const pagePath = c.req.query("path");
    const fromSha = c.req.query("from");
    const toSha = c.req.query("to") || "HEAD";
    if (!pagePath || !fromSha) {
      throw badRequest("Query parameters 'path' and 'from' are required.");
    }
    const diff = await kbService.getPageDiff(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      pagePath,
      fromSha,
      toSha,
    );
    return c.json({ diff });
  });

  routes.post("/kbs/:kbId/pages/rollback", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = RollbackBodySchema.parse(body);
    const sha = parsed.revisionSha ?? parsed.targetSha ?? "";
    const page = await kbService.rollbackPage(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      {
        path: parsed.path,
        revisionSha: sha,
        message: parsed.message ?? parsed.commitMessage,
        authorName: parsed.authorName,
        authorEmail: parsed.authorEmail,
      },
    );
    return c.json({ page });
  });

  routes.get("/kbs/:kbId/graph", async (c) => {
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const { kb, versionTag, etag } = await kbService.computeKbEtag(
      actor,
      kbId,
      "graph",
    );
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    const bytes = await kbService.getOrSetJsonBytes(
      "graph",
      kb.id,
      versionTag,
      "",
      () => kbService.getGraphForKb(kb),
    );
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(bytes, 200);
  });

  routes.get("/kbs/:kbId/lint", async (c) => {
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const { kb, versionTag, etag } = await kbService.computeKbEtag(
      actor,
      kbId,
      "lint",
    );
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    const bytes = await kbService.getOrSetJsonBytes(
      "lint",
      kb.id,
      versionTag,
      "",
      () => kbService.lintKnowledgeBaseForKb(kb),
    );
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(bytes, 200);
  });

  routes.post("/kbs/:kbId/facts/sweep", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = FactSweepBodySchema.parse(body);
    const result = await kbService.runFactSweep(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result, result.createdProposals.length > 0 ? 201 : 200);
  });

  routes.get("/kbs/:kbId/export/okf", async (c) => {
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
    const { kb, versionTag, etag } = await kbService.computeKbEtag(
      actor,
      kbId,
      "export",
    );
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    const bytes = await kbService.getOrSetJsonBytes(
      "export",
      kb.id,
      versionTag,
      "",
      () => kbService.exportOkfBundleForKb(kb),
    );
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(bytes, 200);
  });

  routes.post("/kbs/:kbId/import/okf", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = ImportOkfBundleInputSchema.parse(body);
    const result = await kbService.importOkfBundle(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/claims", async (c) => {
    const claims = await kbService.getClaims(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json(claims);
  });

  routes.post("/kbs/:kbId/claims/check-diff", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CheckDiffRequestSchema.parse(body);
    const result = await kbService.checkDiffDrift(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/proposals", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateProposalBodySchema.parse(body);
    const result = await kbService.createProposal(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result, 201);
  });

  routes.get("/kbs/:kbId/proposals", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const status = c.req.query("status");
    const result = await kbService.listProposals(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      { ...query, ...(status ? { status } : {}) },
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/proposals/:proposalId", async (c) => {
    const result = await kbService.getProposal(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("proposalId"),
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/proposals/:proposalId/approve", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = ReviewProposalInputSchema.parse(body ?? {});
    try {
      const result = await kbService.approveProposal(
        c.get("principal") ?? c.get("auth"),
        c.req.param("kbId"),
        c.req.param("proposalId"),
        parsed,
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof PageVersionConflictError) {
        const requestId = c.get("requestId");
        const traceId = c.get("traceId");
        return c.json(
          {
            error: {
              code: "version_conflict",
              message: error.message,
              currentVersionHash: error.currentVersionHash,
              ...(requestId ? { requestId } : {}),
              ...(traceId ? { traceId } : {}),
            },
          },
          error.status,
        );
      }
      throw error;
    }
  });

  routes.post("/kbs/:kbId/proposals/:proposalId/reject", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = ReviewProposalInputSchema.parse(body ?? {});
    const result = await kbService.rejectProposal(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("proposalId"),
      parsed,
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/sources", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const result = await kbService.listSourcesPaginated(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      query,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/sources", async (c) => {
    const kbId = c.req.param("kbId");
    const actor = c.get("principal") ?? c.get("auth");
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
      const source = await kbService.ingestSource(actor, kbId, {
        type: "upload",
        name,
        filename: fileEntry.name || name,
        rawBytes,
        mimeType: fileEntry.type || undefined,
      });
      return c.json({ source }, 201);
    }

    const body = await parseJsonBody(c.req.raw);
    const parsed = JsonSourceBodySchema.parse(body);
    const uri = parsed.uri ?? parsed.url ?? parsed.repoUrl;
    const name =
      parsed.name ?? parsed.filename ?? uri ?? `source-${Date.now()}`;

    const source = await kbService.ingestSource(actor, kbId, {
      type: parsed.type,
      name,
      uri,
      filename: parsed.filename,
      content: parsed.content,
      contentBase64: parsed.contentBase64,
      mimeType: parsed.mimeType,
      config: parsed.config,
    });
    return c.json({ source }, 201);
  });

  routes.get("/kbs/:kbId/sources/:sourceId/chunks", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "chunkIndex",
      sortOrder: "asc",
    });
    const result = await kbService.listSourceChunksPaginated(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("sourceId"),
      query,
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/sources/:sourceId/sync", async (c) => {
    const result = await kbService.syncSource(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("sourceId"),
    );
    return c.json(result);
  });

  routes.delete("/kbs/:kbId/sources/:sourceId", async (c) => {
    await kbService.deleteSource(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("sourceId"),
    );
    return c.json({ deleted: true });
  });

  routes.post("/kbs/:kbId/compile", async (c) => {
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = CompileBodySchema.parse(body ?? {});
    const job = await kbService.triggerCompile(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json({ job }, 202);
  });

  routes.post("/kbs/:kbId/reindex", async (c) => {
    const result = await kbService.reindexKnowledgeBase(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/jobs", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const result = await kbService.listCompileJobsPaginated(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      query,
    );
    return c.json(result);
  });

  routes.get("/kbs/:kbId/faqs", async (c) => {
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "updatedAt",
      sortOrder: "desc",
    });
    const rawEnabledOnly = c.req.query("enabledOnly")?.trim().toLowerCase();
    const enabledOnly = rawEnabledOnly === "true" || rawEnabledOnly === "1";
    const result = await kbService.listFaqs(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      {
        enabledOnly: enabledOnly || undefined,
        q: query.q,
        page: query.page,
        pageSize: query.pageSize,
      },
    );
    return c.json(result);
  });

  routes.post("/kbs/:kbId/faqs", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateKbFaqInputSchema.parse(body);
    const result = await kbService.createFaq(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result, 201);
  });

  routes.post("/kbs/:kbId/faqs/from-feedback", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = CreateFaqFromFeedbackBodySchema.parse(body);
    const result = await kbService.createFaqFromFeedback(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      parsed,
    );
    return c.json(result, 201);
  });

  routes.patch("/kbs/:kbId/faqs/:faqId", async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateKbFaqInputSchema.parse(body);
    const result = await kbService.updateFaq(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("faqId"),
      parsed,
    );
    return c.json(result);
  });

  routes.delete("/kbs/:kbId/faqs/:faqId", async (c) => {
    const result = await kbService.deleteFaq(
      c.get("principal") ?? c.get("auth"),
      c.req.param("kbId"),
      c.req.param("faqId"),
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
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
