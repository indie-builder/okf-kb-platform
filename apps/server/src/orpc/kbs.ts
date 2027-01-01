import { kbsContract } from "@okf-kb/shared/contract";
import { implement } from "@orpc/server";
import { matchesIfNoneMatch } from "../lib/cache.js";
import { compact } from "../routes/helpers.js";
import {
  actorOf,
  type OrpcHttpContext,
  paginateForContext,
  paginationOf,
} from "./context.js";

const kbsOs = implement(kbsContract).$context<OrpcHttpContext>();

export const kbsRouter = kbsOs.router({
  get: kbsOs.get.handler(async ({ input, context }) => ({
    kb: (
      await context.kbService.requireKbPermission(
        actorOf(context),
        input.params.kbId,
        "kb:read",
      )
    ).kb,
  })),

  getActivity: kbsOs.getActivity.handler(({ input, context }) =>
    context.kbService.getKbActivity(actorOf(context), input.params.kbId),
  ),

  saveDomain: kbsOs.saveDomain.handler(({ input, context }) =>
    context.kbService.saveBusinessPage(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  compileScenario: kbsOs.compileScenario.handler(({ input, context }) =>
    context.kbService.compileScenario(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  readScenarioEvidence: kbsOs.readScenarioEvidence.handler(
    ({ input, context }) =>
      context.kbService.readScenarioEvidence(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
  ),

  evaluateScenarios: kbsOs.evaluateScenarios.handler(({ input, context }) =>
    context.kbService.runScenarioEvaluation(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  listScenarioEvaluations: kbsOs.listScenarioEvaluations.handler(
    ({ input, context }) =>
      context.kbService.evaluationHistory(
        actorOf(context),
        input.params.kbId,
        paginationOf(context),
      ),
  ),

  getScenarioEvaluation: kbsOs.getScenarioEvaluation.handler(
    ({ input, context }) =>
      context.kbService.getEvaluation(
        actorOf(context),
        input.params.kbId,
        input.params.runId,
      ),
  ),

  listScenarios: kbsOs.listScenarios.handler(({ input, context }) =>
    context.kbService.listScenarios(actorOf(context), input.params.kbId),
  ),

  saveScenario: kbsOs.saveScenario.handler(({ input, context }) =>
    context.kbService.saveBusinessPage(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  getQaProfile: kbsOs.getQaProfile.handler(({ input, context }) =>
    context.kbService.getKbQaProfile(actorOf(context), input.params.kbId),
  ),

  update: kbsOs.update.handler(async ({ input, context }) => ({
    kb: await context.kbService.updateKnowledgeBase(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  })),

  delete: kbsOs.delete.handler(async ({ input, context }) => {
    await context.kbService.deleteKnowledgeBase(
      actorOf(context),
      input.params.kbId,
    );
    return { deleted: true as const };
  }),

  getPageContent: kbsOs.getPageContent.handler(async ({ input, context }) => {
    const actor = actorOf(context);
    const { kbId } = input.params;
    const { path } = input.query;
    const { etag } = await context.kbService.computeKbEtag(
      actor,
      kbId,
      "page",
      path,
    );
    const headers = { etag, "cache-control": "private, no-cache" };
    if (
      matchesIfNoneMatch(
        input.headers?.["if-none-match"] ??
          context.c.req.header("if-none-match"),
        etag,
      )
    ) {
      return { status: 304 as const, headers };
    }
    try {
      return {
        status: 200 as const,
        headers,
        body: await context.kbService.getPageContent(actor, kbId, path),
      };
    } catch (err) {
      context.c.header("ETag", etag);
      context.c.header("Cache-Control", "private, no-cache");
      throw err;
    }
  }),

  upsertPageContent: kbsOs.upsertPageContent.handler(
    async ({ input, context }) => {
      const actor = actorOf(context);
      const { kbId } = input.params;
      const force = input.body.force ?? input.query?.force === "true";
      const ifMatch =
        input.headers?.["if-match"] ?? context.c.req.header("if-match");
      const res = await context.kbService.upsertPageContent(
        actor,
        kbId,
        compact({ ...input.body, force, ifMatch }),
      );
      const { etag } = await context.kbService.computeKbEtag(
        actor,
        kbId,
        "page",
        res.page.path,
      );
      return {
        status: 200 as const,
        headers: { etag },
        body: res,
      };
    },
  ),

  verifyPage: kbsOs.verifyPage.handler(({ input, context }) =>
    context.kbService.verifyPage(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  applyPageClaims: kbsOs.applyPageClaims.handler(({ input, context }) =>
    context.kbService.applyPageClaims(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  checkDuplicatePages: kbsOs.checkDuplicatePages.handler(({ input, context }) =>
    context.kbService.checkDuplicatePages(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  deletePageContent: kbsOs.deletePageContent.handler(
    async ({ input, context }) => {
      await context.kbService.deletePageContent(
        actorOf(context),
        input.params.kbId,
        input.query.path,
      );
      return { deleted: true as const };
    },
  ),

  movePage: kbsOs.movePage.handler(({ input, context }) =>
    context.kbService.movePage(actorOf(context), input.params.kbId, input.body),
  ),

  getPageHistory: kbsOs.getPageHistory.handler(async ({ input, context }) => {
    const path = input.query?.path || undefined;
    const all = await context.kbService.getPageHistory(
      actorOf(context),
      input.params.kbId,
      path,
      500,
    );
    return paginateForContext(
      context,
      all,
      "revisions|sha message authorName pagePath|committedAt authorName",
      { pageSize: 50 },
    );
  }),

  getPageDiff: kbsOs.getPageDiff.handler(async ({ input, context }) => ({
    diff: await context.kbService.getPageDiff(
      actorOf(context),
      input.params.kbId,
      input.query.path,
      input.query.from,
      input.query.to || "HEAD",
    ),
  })),

  rollbackPage: kbsOs.rollbackPage.handler(async ({ input, context }) => ({
    page: await context.kbService.rollbackPage(
      actorOf(context),
      input.params.kbId,
      {
        ...input.body,
        revisionSha: input.body.revisionSha ?? input.body.targetSha ?? "",
        message: input.body.message ?? input.body.commitMessage,
      },
    ),
  })),

  runFactSweep: kbsOs.runFactSweep.handler(async ({ input, context }) => {
    const res = await context.kbService.runFactSweep(
      actorOf(context),
      input.params.kbId,
      input.body,
    );
    return res.createdProposals.length > 0
      ? { status: 201 as const, body: res }
      : { status: 200 as const, body: res };
  }),

  migrateV03: kbsOs.migrateV03.handler(({ input, context }) =>
    context.kbService.migrateOkfV03(
      actorOf(context),
      input.params.kbId,
      input.body ?? {},
    ),
  ),

  sharePattern: kbsOs.sharePattern.handler(({ input, context }) =>
    context.kbService.sharePattern(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  pullPatterns: kbsOs.pullPatterns.handler(({ input, context }) =>
    context.kbService.pullPatterns(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  exportOkf: kbsOs.exportOkf.handler(async ({ input, context }) => {
    const { kb } = await context.kbService.requireKbPermission(
      actorOf(context),
      input.params.kbId,
      "kb:read",
    );
    const res = await context.kbService.exportOkfBundleForKb(kb);
    const etag = `"okf-${res.headSha}"`;
    const headers = { etag, "cache-control": "private, no-cache" };
    if (
      matchesIfNoneMatch(
        input.headers?.["if-none-match"] ??
          context.c.req.header("if-none-match"),
        etag,
      )
    ) {
      return { status: 304 as const, headers };
    }
    return {
      status: 200 as const,
      headers,
      body: res,
    };
  }),

  importOkf: kbsOs.importOkf.handler(({ input, context }) =>
    context.kbService.importOkfBundle(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  pushBundle: kbsOs.pushBundle.handler(({ input, context }) =>
    context.kbService.pushOkfBundle(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  getClaims: kbsOs.getClaims.handler(async ({ input, context }) => {
    const data = await context.kbService.getClaims(
      actorOf(context),
      input.params.kbId,
    );
    return input.query?.view === "issues" ? { issues: data.issues } : data;
  }),

  checkDiff: kbsOs.checkDiff.handler(({ input, context }) =>
    context.kbService.checkDiffDrift(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  createProposal: kbsOs.createProposal.handler(({ input, context }) =>
    context.kbService.createProposal(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  listProposals: kbsOs.listProposals.handler(({ input, context }) =>
    context.kbService.listProposals(
      actorOf(context),
      input.params.kbId,
      compact({
        ...paginationOf(context, { sortBy: "createdAt" }),
        status: input.query?.status || undefined,
      }),
    ),
  ),

  getProposal: kbsOs.getProposal.handler(({ input, context }) =>
    context.kbService.getProposal(
      actorOf(context),
      input.params.kbId,
      input.params.proposalId,
    ),
  ),

  approveProposal: kbsOs.approveProposal.handler(({ input, context }) =>
    context.kbService.approveProposal(
      actorOf(context),
      input.params.kbId,
      input.params.proposalId,
      input.body ?? {},
    ),
  ),

  rejectProposal: kbsOs.rejectProposal.handler(({ input, context }) =>
    context.kbService.rejectProposal(
      actorOf(context),
      input.params.kbId,
      input.params.proposalId,
      input.body ?? {},
    ),
  ),

  listSources: kbsOs.listSources.handler(({ input, context }) =>
    context.kbService.listSourcesPaginated(
      actorOf(context),
      input.params.kbId,
      paginationOf(context, { sortBy: "createdAt" }),
    ),
  ),

  listRawFiles: kbsOs.listRawFiles.handler(({ input, context }) =>
    context.kbService.listRawFiles(actorOf(context), input.params.kbId),
  ),

  getSourceContent: kbsOs.getSourceContent.handler(
    async ({ input, context }) => ({
      ...(await context.kbService.getSourceContent(
        actorOf(context),
        input.params.kbId,
        input.params.sourceId,
      )),
      untrusted: true as const,
    }),
  ),

  listSourceChunks: kbsOs.listSourceChunks.handler(({ input, context }) =>
    context.kbService.listSourceChunksPaginated(
      actorOf(context),
      input.params.kbId,
      input.params.sourceId,
      paginationOf(context, { sortBy: "chunkIndex", sortOrder: "asc" }),
    ),
  ),

  syncSource: kbsOs.syncSource.handler(({ input, context }) =>
    context.kbService.syncSource(
      actorOf(context),
      input.params.kbId,
      input.params.sourceId,
    ),
  ),

  deleteSource: kbsOs.deleteSource.handler(async ({ input, context }) => {
    await context.kbService.deleteSource(
      actorOf(context),
      input.params.kbId,
      input.params.sourceId,
    );
    return { deleted: true as const };
  }),

  triggerCompile: kbsOs.triggerCompile.handler(async ({ input, context }) => ({
    job: await context.kbService.triggerCompile(
      actorOf(context),
      input.params.kbId,
      input.body ?? {},
    ),
  })),

  reindex: kbsOs.reindex.handler(({ input, context }) =>
    context.kbService.reindexKnowledgeBase(actorOf(context), input.params.kbId),
  ),

  listJobs: kbsOs.listJobs.handler(({ input, context }) =>
    context.kbService.listCompileJobsPaginated(
      actorOf(context),
      input.params.kbId,
      paginationOf(context, { sortBy: "createdAt" }),
    ),
  ),

  createRequest: kbsOs.createRequest.handler(({ input, context }) =>
    context.kbService.submitKnowledgeRequest(
      actorOf(context),
      input.params.kbId,
      input.body.question,
    ),
  ),

  listRequests: kbsOs.listRequests.handler(({ input, context }) =>
    context.kbService.listKnowledgeRequests(
      actorOf(context),
      input.params.kbId,
      {
        ...paginationOf(context),
        status: input.query?.status,
        scope: input.query?.scope,
      },
    ),
  ),

  getRequest: kbsOs.getRequest.handler(({ input, context }) =>
    context.kbService.getKnowledgeRequest(
      actorOf(context),
      input.params.kbId,
      input.params.requestId,
      input.query?.scope === "mine" || input.query?.scope === "team"
        ? input.query.scope
        : undefined,
    ),
  ),

  replyToRequest: kbsOs.replyToRequest.handler(({ input, context }) =>
    context.kbService.replyToRequest(
      actorOf(context),
      input.params.kbId,
      input.params.requestId,
      input.body,
    ),
  ),

  listFaqs: kbsOs.listFaqs.handler(({ input, context }) => {
    const { q, page, pageSize } = paginationOf(context, {
      sortBy: "updatedAt",
    });
    const enabledOnly =
      /^(true|1)$/iu.test(input.query?.enabledOnly?.trim() ?? "") || undefined;
    return context.kbService.listFaqs(actorOf(context), input.params.kbId, {
      enabledOnly,
      q,
      page,
      pageSize,
    });
  }),

  createFaq: kbsOs.createFaq.handler(({ input, context }) =>
    context.kbService.createFaq(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  createFaqFromFeedback: kbsOs.createFaqFromFeedback.handler(
    ({ input, context }) =>
      context.kbService.createFaqFromFeedback(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
  ),

  updateFaq: kbsOs.updateFaq.handler(({ input, context }) =>
    context.kbService.updateFaq(
      actorOf(context),
      input.params.kbId,
      input.params.faqId,
      input.body,
    ),
  ),

  deleteFaq: kbsOs.deleteFaq.handler(({ input, context }) =>
    context.kbService.deleteFaq(
      actorOf(context),
      input.params.kbId,
      input.params.faqId,
    ),
  ),
});
