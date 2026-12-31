import * as S from "@okf-kb/shared";
import { z } from "zod";
import { badRequest } from "../services/errors.js";
import {
  type KbService,
  PageVersionConflictError,
  ProposalRequiredError,
} from "../services/kb-service.js";
import * as H from "./helpers.js";

const { s1, ob, os, str, ostr, tstr, intMax, mode } = H.Z;
const UpsertBody = S.UpsertOkfPageInputSchema.extend({ force: ob });
const RollbackBody = z
  .object({
    path: str(1000),
    revisionSha: s1.optional(),
    targetSha: s1.optional(),
    message: ostr(500),
    commitMessage: ostr(500),
    authorName: ostr(120),
    authorEmail: z.string().email().optional(),
  })
  .refine((d) => Boolean(d.revisionSha || d.targetSha), {
    message: "Either revisionSha or targetSha is required.",
  });
const SourceBody = z.object({
  type: S.DataSourceTypeSchema.default("upload"),
  name: ostr(255),
  uri: ostr(2048),
  url: ostr(2048),
  repoUrl: ostr(2048),
  filename: ostr(512),
  content: os,
  contentBase64: os,
  mimeType: s1.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
const CompileBody = z.object({
  type: S.CompileJobTypeSchema.optional(),
  mode: z.enum(["full", "incremental", "init", "update"]).optional(),
  force: ob,
  language: ostr(32),
  compilerMode: mode,
  instructions: z.string().max(4000).optional(),
  maxPages: intMax(100),
  sourceIds: z.array(s1).max(200).optional(),
  resumeJobId: s1.optional(),
});
const VerifyBody = S.VerifyPageInputSchema.extend({
  page: ostr(1000),
  path: ostr(1000),
}).refine((d) => Boolean(d.page || d.path), {
  message: "Either page or path is required.",
});
const ClaimsBody = z.object({
  path: str(1000),
  operations: z.array(S.ClaimOperationSchema).min(1),
});
const DupBody = z.object({
  path: ostr(1000),
  title: tstr(500),
  markdown: z.string(),
  aliases: z.array(s1).max(50).optional(),
  threshold: z.number().min(0).max(1).optional(),
  limit: intMax(50),
});
const ProposalBody = S.CreateProposalInputSchema.extend({ blockOnDlp: ob });
const SweepBody = z.object({
  targetPath: str(1000),
  staleClaim: str(2000),
  newFact: str(2000),
  applyAsProposals: ob,
  replaceRestatementsWithLink: ob,
  summary: z.string().max(400).optional(),
});
const FaqFbBody = z.object({
  feedbackId: z.string().trim().min(1),
  question: tstr(2000).optional(),
  answer: tstr(50000),
  similarQuestions: z.array(tstr(2000)).max(50).optional(),
  sourcePage: z.string().max(1000).optional(),
  tags: z.array(tstr(100)).max(50).optional(),
  resolveFeedback: ob,
});

const reqPath = (c: H.Ctx) => {
  const v = c.req.query("path");
  if (!v) throw badRequest("Query parameter 'path' is required.");
  return v;
};
function conflictRes(c: H.Ctx, err: unknown, allowProp = false) {
  const isProp = allowProp && err instanceof ProposalRequiredError;
  const isVer = err instanceof PageVersionConflictError;
  if (!isProp && !isVer) throw err;
  const error = H.compact({
    code: isProp ? err.code : "version_conflict",
    message: err.message,
    currentVersionHash: isVer ? err.currentVersionHash : undefined,
    requestId: c.get("requestId") || undefined,
    traceId: c.get("traceId") || undefined,
  });
  return c.json({ error }, err.status);
}

export function createKbRoutes(s: KbService) {
  const r = H.createRouter();
  const { g, p, d: del, pj, oj, pa, pu } = H.bind(r, "/kbs/:kbId");
  const { pq } = H;
  const Rev = S.ReviewProposalInputSchema;
  const cached = (
    path: string,
    ep: string,
    load: (kb: S.KnowledgeBase, c: H.Ctx) => Promise<unknown>,
    keyed = false,
  ) =>
    g(path, async (a, id, _, c) => {
      const qk = keyed ? new URL(c.req.url).search : undefined;
      const { kb, versionTag, etag } = await s.computeKbEtag(
        a,
        id,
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
  g("", async (a, id) => ({
    kb: (await s.requireKbPermission(a, id, "kb:read")).kb,
  }));
  g("/activity", s.getKbActivity.bind(s));
  pj("/domains", S.SaveDomainSchema, (a, id, data, _, c) =>
    s
      .saveBusinessPage(a, id, data)
      .catch((error: unknown) => conflictRes(c, error, true)),
  );
  pj("/scenarios/compile", S.ScenarioCompileSchema, s.compileScenario.bind(s));
  pj(
    "/scenarios/evidence",
    S.ReadScenarioEvidenceSchema,
    s.readScenarioEvidence.bind(s),
  );
  pj(
    "/scenarios/evaluate",
    S.RunEvaluationSchema,
    s.runScenarioEvaluation.bind(s),
  );
  g("/scenarios/evaluations", (a, id, _, c) =>
    s.evaluationHistory(a, id, pq(c)),
  );
  g("/scenarios/evaluations/:runId", s.getEvaluation.bind(s));
  g("/scenarios", s.listScenarios.bind(s));
  pj("/scenarios", S.SaveScenarioSchema, (a, id, data, _, c) =>
    s
      .saveBusinessPage(a, id, data)
      .catch((error: unknown) => conflictRes(c, error, true)),
  );
  g("/qa-profile", s.getKbQaProfile.bind(s));
  pa("", S.UpdateKnowledgeBaseInputSchema, s.updateKnowledgeBase.bind(s), "kb");
  del("", s.deleteKnowledgeBase.bind(s));
  const pgSpec = "pages|path title type description tags|path title type";
  cached(
    "/pages",
    "pages",
    async (kb, c) =>
      H.pag(c, await s.listPagesForKb(kb), pgSpec, { sortOrder: "asc" }),
    true,
  );
  g("/pages/content", async (a, id, _, c) => {
    const path = reqPath(c);
    const { etag } = await s.computeKbEtag(a, id, "page", path);
    return H.checkEtag(c, etag) ?? s.getPageContent(a, id, path);
  });
  pu("/pages/content", UpsertBody, async (a, id, d, _, c) => {
    const force = d.force ?? c.req.query("force") === "true";
    const ifMatch = c.req.header("if-match");
    try {
      const inp = H.compact({ ...d, force, ifMatch });
      const res = await s.upsertPageContent(a, id, inp);
      const { etag } = await s.computeKbEtag(a, id, "page", res.page.path);
      c.header("ETag", etag);
      return res;
    } catch (err) {
      return conflictRes(c, err, true);
    }
  });
  pj("/pages/verify", VerifyBody, (a, id, data, _, c) =>
    s.verifyPage(a, id, data).catch((err: unknown) => conflictRes(c, err)),
  );
  pj("/pages/claims", ClaimsBody, s.applyPageClaims.bind(s));
  pj("/pages/check-duplicate", DupBody, s.checkDuplicatePages.bind(s));
  del("/pages/content", (a, id, _, c) =>
    s.deletePageContent(a, id, reqPath(c)),
  );
  pj("/pages/move", S.MoveOkfPageInputSchema, s.movePage.bind(s));
  const revSpec =
    "revisions|sha message authorName pagePath|committedAt authorName";
  g("/pages/history", async (a, id, _, c) => {
    const q = c.req.query("path") || undefined;
    return H.pag(c, await s.getPageHistory(a, id, q, 500), revSpec, {
      pageSize: 50,
    });
  });
  g(
    "/pages/diff",
    (a, id, _, c) => {
      const [path, from] = [c.req.query("path"), c.req.query("from")];
      if (!path || !from)
        throw badRequest("Query parameters 'path' and 'from' are required.");
      return s.getPageDiff(a, id, path, from, c.req.query("to") || "HEAD");
    },
    "diff",
  );
  pj(
    "/pages/rollback",
    RollbackBody,
    (a, id, d) =>
      s.rollbackPage(a, id, {
        ...d,
        revisionSha: d.revisionSha ?? d.targetSha ?? "",
        message: d.message ?? d.commitMessage,
      }),
    "page",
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
  cached("/lint", "lint", s.lintKnowledgeBaseForKb.bind(s));
  pj("/facts/sweep", SweepBody, async (a, id, d, _, c) => {
    const res = await s.runFactSweep(a, id, d);
    return c.json(res, res.createdProposals.length > 0 ? 201 : 200);
  });
  oj("/migrate-v03", S.MigrateOkfV03InputSchema, s.migrateOkfV03.bind(s));
  pj("/patterns/share", S.SharePatternInputSchema, s.sharePattern.bind(s));
  pj("/patterns/pull", S.PullPatternsInputSchema, s.pullPatterns.bind(s));
  g("/export/okf", async (a, id, _, c) => {
    const { kb } = await s.requireKbPermission(a, id, "kb:read");
    const res = await s.exportOkfBundleForKb(kb);
    const etag = `"okf-${res.headSha}"`;
    const hit = H.checkEtag(c, etag);
    if (hit) return hit;
    return res;
  });
  g("/export/viz", async (a, id, _, c) => {
    const { html, cspHeader, filename } = await s.exportOkfViz(a, id);
    c.header("Content-Type", "text/html; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", cspHeader);
    c.header("Cache-Control", "private, no-store");
    return c.body(html, 200);
  });
  pj("/import/okf", S.ImportOkfBundleInputSchema, s.importOkfBundle.bind(s));
  pj("/bundle/push", S.PushOkfBundleInputSchema, s.pushOkfBundle.bind(s));
  g("/claims", async (a, id, _, c) => {
    const data = await s.getClaims(a, id);
    return c.req.query("view") === "issues" ? { issues: data.issues } : data;
  });
  pj("/claims/check-diff", S.CheckDiffRequestSchema, s.checkDiffDrift.bind(s));
  pj("/proposals", ProposalBody, s.createProposal.bind(s), 201);
  g("/proposals", (a, id, _, c) =>
    s.listProposals(
      a,
      id,
      H.compact({
        ...pq(c, { sortBy: "createdAt" }),
        status: c.req.query("status") || undefined,
      }),
    ),
  );
  g("/proposals/:proposalId", s.getProposal.bind(s));
  oj("/proposals/:proposalId/approve", Rev, async (a, id, d, pid, c) => {
    try {
      return await s.approveProposal(a, id, pid, d);
    } catch (err) {
      return conflictRes(c, err);
    }
  });
  oj("/proposals/:proposalId/reject", Rev, (a, id, d, pid) =>
    s.rejectProposal(a, id, pid, d),
  );
  g("/sources", (a, id, _, c) =>
    s.listSourcesPaginated(a, id, pq(c, { sortBy: "createdAt" })),
  );
  p(
    "/sources",
    async (a, id, _, c) => {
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
        return s.ingestSource(a, id, {
          type: "upload",
          name,
          filename: file.name || name,
          rawBytes,
          mimeType: file.type || undefined,
        });
      }
      const d = await H.parseBody(c, SourceBody);
      const uri = d.uri ?? d.url ?? d.repoUrl;
      const name = d.name ?? d.filename ?? uri ?? `source-${Date.now()}`;
      return s.ingestSource(a, id, { ...d, name, uri });
    },
    [201, "source"],
  );
  g("/raw-files", s.listRawFiles.bind(s));
  g("/sources/:sourceId/content", s.getSourceContent.bind(s));
  g("/sources/:sourceId/chunks", (a, id, sid, c) => {
    const q = pq(c, { sortBy: "chunkIndex", sortOrder: "asc" });
    return s.listSourceChunksPaginated(a, id, sid, q);
  });
  p("/sources/:sourceId/sync", s.syncSource.bind(s));
  del("/sources/:sourceId", s.deleteSource.bind(s));
  oj("/compile", CompileBody, s.triggerCompile.bind(s), [202, "job"]);
  p("/reindex", s.reindexKnowledgeBase.bind(s));
  g("/jobs", (a, id, _, c) =>
    s.listCompileJobsPaginated(a, id, pq(c, { sortBy: "createdAt" })),
  );
  pj(
    "/requests",
    S.RequestKnowledgeInputSchema,
    (a, id, d) => s.submitKnowledgeRequest(a, id, d.question),
    201,
  );
  g("/requests", (a, id, _, c) =>
    s.listKnowledgeRequests(a, id, {
      ...pq(c),
      status: S.RequestStatusSchema.optional().parse(c.req.query("status")),
      scope: z.enum(["mine", "team"]).optional().parse(c.req.query("scope")),
    }),
  );
  g("/requests/:requestId", (a, id, reqId, c) => {
    const rawScope = c.req.query("scope");
    const scope =
      rawScope === "mine" || rawScope === "team" ? rawScope : undefined;
    return s.getKnowledgeRequest(a, id, reqId, scope);
  });
  pj(
    "/requests/:requestId/reply",
    S.ReplyToRequestInputSchema,
    (a, id, d, rid) => s.replyToRequest(a, id, rid, d),
  );
  g("/faqs", (a, id, _, c) => {
    const { q, page, pageSize } = pq(c, { sortBy: "updatedAt" });
    const en =
      /^(true|1)$/iu.test(c.req.query("enabledOnly")?.trim() ?? "") ||
      undefined;
    return s.listFaqs(a, id, { enabledOnly: en, q, page, pageSize });
  });
  pj("/faqs", S.CreateKbFaqInputSchema, s.createFaq.bind(s), 201);
  pj("/faqs/from-feedback", FaqFbBody, s.createFaqFromFeedback.bind(s), 201);
  const UpFaq = S.UpdateKbFaqInputSchema;
  pa("/faqs/:faqId", UpFaq, (a, id, d, fid) => s.updateFaq(a, id, fid, d));
  del("/faqs/:faqId", s.deleteFaq.bind(s));
  return r;
}
