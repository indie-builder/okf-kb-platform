import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { publicationState } from "@okf-kb/shared";
import { validateCandidate } from "./scenario-ops.js";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../../lib/pagination.js";
import {
  AppError,
  badRequest,
  conflict,
  type ErrorCode,
  errorMessage,
  notFound,
} from "../errors.js";
import type { KbService } from "../kb-service.js";
import * as d from "./diff-utils.js";
import * as u from "./text-utils.js";
import {
  type AuthActor,
  type CreateFaqFromFeedbackInput,
  type FactSweepCreatedProposal,
  type FactSweepInput,
  type FactSweepPlannedEdit,
  type FactSweepResponse,
  PageVersionConflictError,
  requesterId,
  toPrincipal,
} from "./types.js";

export async function createFaqFromFeedbackImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: CreateFaqFromFeedbackInput,
) {
  const { db } = s;
  const { kb } = await s.requireKbPermission(a, kbId, "page:write");
  const fb = await db.getChatFeedbackById(i.feedbackId);
  if (
    !fb ||
    fb.workspaceId !== kb.workspaceId ||
    (fb.targetKbId && fb.targetKbId !== kb.id)
  ) {
    throw notFound(
      `Feedback "${i.feedbackId}" not found in knowledge base "${kbId}".`,
    );
  }
  let question = i.question?.trim() ?? "";
  if (!question) {
    const [msg, msgs, sess] = await Promise.all([
      db.getChatMessage(fb.messageId),
      db.listChatMessages(fb.sessionId),
      db.getChatSession(fb.sessionId),
    ]);
    const par = msg?.parentMessageId
      ? msgs.find((m) => m.id === msg.parentMessageId)?.plainText?.trim()
      : "";
    const idx = msgs.findIndex((m) => m.id === fb.messageId);
    const near = [...(idx > 0 ? msgs.slice(0, idx) : msgs)]
      .reverse()
      .find((m) => m.role === "user" && m.plainText.trim());
    question = par || near?.plainText.trim() || sess?.title?.trim() || "";
  }
  if (!question)
    throw badRequest(
      "Unable to infer question from feedback; provide 'question' explicitly.",
    );
  const { faq } = await s.createFaq(a, kbId, {
    feedbackId: fb.id,
    question,
    answer: i.answer,
    similarQuestions: i.similarQuestions,
    sourcePage: i.sourcePage ?? fb.targetPage ?? undefined,
    tags: i.tags ?? fb.tags,
  });
  let feedback = fb;
  if (i.resolveFeedback !== false) {
    const targetKbId = fb.targetKbId ?? kb.id;
    const patch = {
      governanceStatus: "resolved" as const,
      updatedAt: new Date().toISOString(),
    };
    feedback =
      (await db.updateChatFeedbackGovernance(targetKbId, fb.id, patch)) ??
      (await db.upsertChatFeedback({ ...fb, targetKbId, ...patch }));
  }
  return { faq, feedback };
}

export async function getWorkspaceOverviewImpl(
  s: KbService,
  a: AuthActor,
  wsId: string,
): Promise<S.WorkspaceOverview> {
  const { db, cache, claimsService: cs } = s;
  const { permissions } = await s.authService.assertWorkspacePermission(
    a,
    wsId,
    "workspace:read",
  );
  const canReview = permissions.has("page:write");
  const canSync = permissions.has("sync:manage");
  const workspace = await db.getWorkspace(wsId);
  if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
  const allow = toPrincipal(a).allowedKbIds;
  const allowSet = allow != null ? new Set(allow) : null;
  const [allKbs, members, apiKeys, aggs] = await Promise.all([
    db.listKnowledgeBases(wsId),
    db.listWorkspaceMembers(wsId),
    db.listApiKeys(wsId),
    db.getWorkspaceKbAggregates(wsId, canReview || canSync, requesterId(a)),
  ]);
  const kbs = await Promise.all(
    (allowSet ? allKbs.filter((kb) => allowSet.has(kb.id)) : allKbs).map(
      async (kb) => {
        const agg = aggs.get(kb.id);
        const claimIssuePages =
          agg && agg.claimsPageCount > 0
            ? await cache.getOrSet(
                `claims-issues-pages:${kb.id}:${await s.getKbVersionTag(kb)}:${agg.sourcesDigest}:${agg.claimsDigest}`,
                async () =>
                  (await cs.inspectKbClaims(kb.id)).issues.map((i) => i.page),
              )
            : [];
        const pageCount = kb.pageCount ?? 0;
        const pages =
          canReview && pageCount > 0 ? await s.listPagesForKb(kb) : [];
        const states = pages.map(publicationState);
        const scenarioReviewCount = (
          await s.scenariosForKb(kb, pages, new Set(claimIssuePages))
        ).filter((r) => r.state === "review").length;
        return {
          ...kb,
          pageCount,
          stats: {
            pageCount,
            sourceCount: agg?.sourceCount ?? 0,
            claimIssueCount: claimIssuePages.length,
            myRequestCount: agg?.myRequestCount ?? 0,
            myAnsweredCount: agg?.myAnsweredCount ?? 0,
            pendingSourceCount: agg?.pendingSourceCount ?? 0,
            errorSourceCount: agg?.errorSourceCount ?? 0,
            ...(canSync && {
              failedConnectionCount: agg?.failedConnectionCount ?? 0,
              partialConnectionCount: agg?.partialConnectionCount ?? 0,
            }),
            ...(canReview && {
              scenarioReviewCount,
              expiredPageCount: states.filter((status) => status === "expired")
                .length,
              draftPageCount: states.filter((status) => status === "draft")
                .length,
              openProposalCount: agg?.openProposalCount ?? 0,
              openRequestCount: agg?.openRequestCount ?? 0,
              openFeedbackCount: agg?.openFeedbackCount ?? 0,
            }),
            lastJobStatus: agg?.lastJobStatus ?? null,
            lastCompiledAt: agg?.lastCompiledAt ?? null,
          },
        };
      },
    ),
  );
  const sum = (f: (x: (typeof kbs)[number]) => number) =>
    kbs.reduce((acc, x) => acc + f(x), 0);
  return {
    workspace,
    kbs,
    summary: {
      kbCount: kbs.length,
      totalSources: sum((x) => x.stats.sourceCount),
      totalPages: sum((x) => x.stats.pageCount),
      totalClaimIssues: sum((x) => x.stats.claimIssueCount),
      memberCount: members.length,
      apiKeyCount: apiKeys.length,
    },
  };
}

export async function getKbQaProfileImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
): Promise<S.KbQaProfileResponse> {
  const { db, cache, claimsService: cs, storageManager: sm } = s;
  const { kb } = await s.requireKbPermission(a, kbId, "kb:read");
  const [vt, sd] = await Promise.all([
    s.getKbVersionTag(kb),
    db.getKbSourcesDigest(kb.id),
  ]);
  const key = `qa-profile:${kb.id}:${vt}:${sd}:${kb.updatedAt}`;
  s._trackQaProfileKey(kb.id, key);
  return cache.getOrSet(key, async () => {
    const st = sm.getKbStorage(kb.id);
    const [sources, syncConns, pages, jobs, claims, indexMarkdown] =
      await Promise.all([
        db.listDataSources(kb.id),
        db.listExternalSyncConnections(kb.id),
        s.listPagesForKb(kb),
        db.listCompileJobs(kb.id),
        cs.inspectKbClaims(kb.id),
        st.exists("index.md").then((ok) => (ok ? st.read("index.md") : null)),
      ]);
    const sourceStats = u.computeKbSourceStats(kb.mode, sources, syncConns);
    const inferredProfile: "code" | "docs" =
      kb.mode === "code"
        ? "code"
        : kb.mode === "docs"
          ? "docs"
          : sourceStats.codeRatio >= 0.6
            ? "code"
            : "docs";
    const qaConfig: S.KbQaConfig = kb.qaConfig ?? {};
    const effectiveProfile: S.EffectiveQaProfile =
      qaConfig.profileMode === "code" || qaConfig.profileMode === "docs"
        ? qaConfig.profileMode
        : inferredProfile;
    const byPage = new Map<string, S.GroundingIssue[]>();
    for (const i of claims.issues)
      (byPage.get(i.page) ?? byPage.set(i.page, []).get(i.page)!).push(i);
    const verifiedPageCount = pages.filter(
      (p) =>
        u.computePageTrustMetadata(p, byPage.get(p.path) ?? []).trustStatus ===
        "verified",
    ).length;
    const done = jobs.find((j) => j.status === "complete");
    const isCode = effectiveProfile === "code";
    return {
      kbId: kb.id,
      kbName: kb.name,
      kbMode: kb.mode,
      effectiveProfile,
      inferredProfile,
      welcomeTitle:
        qaConfig.welcomeTitle?.trim() ||
        (isCode
          ? `Explore ${kb.name} architecture & code`
          : `Ask ${kb.name} docs & workflows`),
      welcomeSubtitle:
        qaConfig.welcomeSubtitle?.trim() ||
        (isCode
          ? "Trace call chains, inspect APIs, and cite exact repository files and OKF sections."
          : "Get grounded SOP steps, policy answers, and verified OKF citations."),
      starterQuestions: u.deriveStarterQuestions({
        kb,
        effectiveProfile,
        pages,
        sources,
        indexMarkdown,
        qaConfig,
      }),
      sourceStats,
      readiness: {
        compiled: pages.length > 0,
        pageCount: pages.length,
        verifiedPageCount,
        driftIssueCount: claims.issues.length,
        lastCompiledAt: done?.finishedAt ?? done?.updatedAt ?? null,
      },
      qaConfig,
    };
  });
}

export async function resolveChatScopeProfileImpl(
  s: KbService,
  a: AuthActor,
  kbs: readonly S.KnowledgeBase[],
): Promise<{
  profile: S.EffectiveQaProfile;
  kbBadges: S.ChatProfileBadge[];
  qaConfig?: S.KbQaConfig;
}> {
  if (kbs.length === 1) {
    const kb = kbs[0]!;
    const p = await getKbQaProfileImpl(s, a, kb.id);
    return {
      profile: p.effectiveProfile,
      kbBadges: [
        u.clean({
          id: kb.id,
          name: kb.name,
          mode: kb.mode,
          dominantSource: p.sourceStats.dominantSource,
        }),
      ],
      qaConfig: p.qaConfig,
    };
  }
  const kbBadges = await Promise.all(
    kbs.slice(0, 20).map(async (kb) =>
      u.clean({
        id: kb.id,
        name: kb.name,
        mode: kb.mode,
        dominantSource: u.computeKbSourceStats(
          kb.mode,
          await s.db.listDataSources(kb.id),
          [],
        ).dominantSource,
      }),
    ),
  );
  return { profile: "cross-kb", kbBadges };
}

export async function runFactSweepImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: FactSweepInput,
): Promise<FactSweepResponse> {
  const apply = Boolean(i.applyAsProposals);
  const perm = await s.requireKbPermission(
    a,
    kbId,
    apply ? "page:write" : "kb:read",
  );
  const targetPath = u.normalizePagePath(i.targetPath);
  if (!i.staleClaim.trim()) throw badRequest("staleClaim must not be empty.");
  if (!i.newFact.trim()) throw badRequest("newFact must not be empty.");
  const st = s.storageManager.getKbStorage(kbId);
  const pages = await Promise.all(
    (await okf.listWikiConceptPaths(st, "/", true)).map(async (fp) => {
      const markdown = await st.read(fp);
      return {
        path: fp.replace(/^\/+/u, ""),
        markdown,
        versionHash: u.sha256Hex(markdown),
      };
    }),
  );
  const target = pages.find((page) => page.path === targetPath);
  if (!target) throw notFound("Target page not found: " + targetPath);
  if (okf.historicalReason(targetPath, target.markdown))
    throw badRequest("A historical record cannot be the authoritative page.");
  const plan = okf.planTriStateFactSweep({
    targetPath,
    staleClaim: i.staleClaim,
    newFact: i.newFact,
    pages,
    replaceRestatementsWithLink: i.replaceRestatementsWithLink,
  });
  const toEdit = (
    e: NonNullable<typeof plan.authoritative>,
  ): FactSweepPlannedEdit =>
    u.clean({
      path: e.path,
      classification: e.classification,
      matchCount: e.matchCount,
      baseVersionHash: e.baseVersionHash,
      diffText: d.buildUnifiedDiff(e.path, e.beforeMarkdown, e.afterMarkdown),
    });
  const authoritative = plan.authoritative ? toEdit(plan.authoritative) : null;
  const restatements = plan.restatements.map(toEdit);
  const createdProposals: FactSweepCreatedProposal[] = [];
  if (apply) {
    for (const e of [
      ...(plan.authoritative ? [plan.authoritative] : []),
      ...plan.restatements,
    ]) {
      const def =
        e.classification === "authoritative"
          ? `Fact sweep (authoritative): update "${plan.staleClaim}" -> "${plan.newFact}"`
          : `Fact sweep (restatement): align with ${plan.targetPath}`;
      const { proposal } = await s.createProposal(
        a,
        kbId,
        u.clean({
          path: e.path,
          markdown: e.afterMarkdown,
          summary: (i.summary?.trim() || def).slice(0, 400),
          baseVersionHash: e.baseVersionHash,
        }),
      );
      createdProposals.push({ ...proposal, classification: e.classification });
    }
    if (createdProposals.length > 0) {
      await s._commitWikiBatch(
        perm.kb,
        `Log fact sweep for ${plan.targetPath} (${createdProposals.length} proposal(s))`,
        { authorName: a.actorName },
        (fs) =>
          u.prependKbLogEntry(fs, {
            action: "fact-sweep",
            summary: `Swept \`${plan.targetPath}\`: "${plan.staleClaim}" -> "${plan.newFact}" (${createdProposals.length} proposal(s), ${plan.historicalPreserved.length} historical preserved)`,
          }),
        false,
      );
    }
  }
  return {
    kbId,
    applied: apply,
    targetPath: plan.targetPath,
    targetTitle: plan.targetTitle,
    staleClaim: plan.staleClaim,
    newFact: plan.newFact,
    totalScanned: plan.totalScanned,
    totalAffected: plan.totalAffected,
    authoritative,
    restatements,
    plannedEdits: [...(authoritative ? [authoritative] : []), ...restatements],
    historicalPreserved: plan.historicalPreserved,
    createdProposals,
  };
}

export async function migrateOkfV03Impl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: S.MigrateOkfV03Input = {},
): Promise<S.MigrateOkfV03Response> {
  const r = await s.requireKbPermission(a, kbId, "kb:update");
  const { kb } = r;
  const dryRun = Boolean(i.dryRun);
  const portableLinks = Boolean(i.portableLinks);
  const st = await s.storageManager.initializeKbStorage(kbId);
  if (dryRun) {
    const res = await okf.migrateBundleToOkfV03(st, {
      dryRun: true,
      portableLinks,
      rootPath: "/",
    });
    return {
      kbId,
      dryRun: true,
      migratedPages: res.migratedPages,
      portableLinksConverted: res.portableLinksConverted,
      warnings: res.warnings,
      commitSha: null,
    };
  }
  let res: okf.OkfV03MigrationResult = {
    dryRun: false,
    migratedPages: [],
    portableLinksConverted: 0,
    warnings: [],
  };
  const msg =
    i.commitMessage?.trim() ||
    `Migrate OKF bundle to v0.3${portableLinks ? " (portable links)" : ""}`;
  const { commitSha } = await s._commitWikiBatch(
    kb,
    msg,
    { authorName: a.actorName },
    async (fs) => {
      res = await okf.migrateBundleToOkfV03(fs, {
        dryRun: false,
        portableLinks,
        rootPath: "/",
      });
      await u.prependKbLogEntry(fs, {
        action: "migrate-v03",
        summary: `Migrated ${res.migratedPages.length} page(s) to OKF v0.3 (${res.portableLinksConverted} portable link(s) converted)`,
      });
    },
    false,
  );
  const { pageCount } = await s.indexer.reindexKnowledgeBase(kb, st);
  await s.db.updateKnowledgeBase(kbId, {
    pageCount,
    updatedAt: u.nextUpdatedAt(kb.updatedAt),
  });
  await s._invalidateKbMeta(kbId, kb.workspaceId);
  await s._invalidatePageClaims(kbId);
  await s._audit(
    a,
    kb.workspaceId,
    "kb.migrate_v03",
    "knowledge_base",
    kbId,
    {
      kbId,
      portableLinks,
      migratedPagesCount: res.migratedPages.length,
      portableLinksConverted: res.portableLinksConverted,
      commitSha,
    },
    r,
  );
  return {
    kbId,
    dryRun: false,
    migratedPages: res.migratedPages,
    portableLinksConverted: res.portableLinksConverted,
    warnings: res.warnings,
    commitSha,
  };
}

export async function sharePatternImpl(
  s: KbService,
  a: AuthActor,
  sourceKbId: string,
  i: S.SharePatternInput,
): Promise<S.SharePatternResponse> {
  await s.requireKbPermission(a, sourceKbId, "kb:read");
  const sourcePage = u.normalizePagePath(i.page);
  const dryRun = Boolean(i.dryRun);
  const targetKbId = i.targetKbId?.trim() || undefined;
  const targetPath = i.targetPath
    ? u.normalizePagePath(i.targetPath)
    : `patterns/${path.posix.basename(sourcePage)}`;
  const srcSt = s.storageManager.getKbStorage(sourceKbId);
  if (!(await srcSt.exists(sourcePage))) {
    throw notFound(
      `Page "${sourcePage}" not found in knowledge base "${sourceKbId}".`,
    );
  }
  const targetPerm =
    targetKbId && !dryRun
      ? await s.requireKbPermission(a, targetKbId, "kb:update")
      : null;
  const rawMarkdown = await srcSt.read(sourcePage);
  const report = okf.sanitizePatternMarkdown(rawMarkdown, {
    entityReplacements: i.entityReplacements,
    customDenylist: i.customDenylist,
    allowedDomains: i.allowedDomains,
  });
  let commitSha: string | null | undefined;
  if (!report.blocked && !dryRun && targetPerm) {
    const targetKb = targetPerm.kb;
    const targetSt = await s.storageManager.initializeKbStorage(targetKb.id);
    const exists = await targetSt.exists(targetPath);
    s._assertKbPageLimit(targetKb, exists);
    const candPage = u.buildOkfPage(targetPath, report.sanitizedMarkdown);
    const dupRes = okf.checkDuplicateSafety(
      {
        path: targetPath,
        title: candPage.title,
        markdown: report.sanitizedMarkdown,
        aliases: candPage.aliases,
      },
      await s._getCachedDuplicateIndexForKb(targetKb),
    );
    if (dupRes.createSafety === "exists" && dupRes.matches.length > 0) {
      const top = dupRes.matches[0]!;
      throw conflict(
        `Target KB "${targetKb.id}" already contains a duplicate pattern at "${top.path}" ("${top.title}").`,
      );
    }
    const finalMd = okf.repairOkfFrontmatter(
      report.sanitizedMarkdown,
      targetPath,
      okf.resolveConceptTypeLabel(targetKb.language),
    ).content;
    const committed = await s._commitWikiBatch(
      targetKb,
      `Share sanitized pattern ${sourcePage} -> ${targetPath}`,
      { authorName: a.actorName },
      async (fs) => {
        await fs.write(targetPath, finalMd);
        await u.prependKbLogEntry(fs, {
          action: "share-pattern",
          summary: `Shared sanitized pattern \`${targetPath}\` from \`${sourceKbId}/${sourcePage}\` (${report.replacementsApplied} replacement(s))`,
        });
      },
    );
    commitSha = committed.commitSha;
    const { pageCount } = await s.indexer.reindexKnowledgeBase(
      targetKb,
      targetSt,
    );
    await s.db.updateKnowledgeBase(targetKb.id, {
      pageCount,
      updatedAt: u.nextUpdatedAt(targetKb.updatedAt),
    });
    await s._invalidateKbMeta(targetKb.id, targetKb.workspaceId);
    await s._invalidatePageClaims(targetKb.id);
    await s._audit(
      a,
      targetKb.workspaceId,
      "pattern.share",
      "okf_page",
      `${targetKb.id}:${targetPath}`,
      {
        sourceKbId,
        sourcePage,
        targetKbId: targetKb.id,
        targetPath,
        replacementsApplied: report.replacementsApplied,
        commitSha,
      },
      targetPerm,
    );
  }
  return u.clean({
    sourceKbId,
    sourcePage,
    targetKbId,
    targetPath: targetKbId || i.targetPath ? targetPath : undefined,
    dryRun,
    blocked: report.blocked,
    findings: report.findings,
    replacementsApplied: report.replacementsApplied,
    sanitizedMarkdown: report.sanitizedMarkdown,
    commitSha,
  });
}

export async function pullPatternsImpl(
  s: KbService,
  a: AuthActor,
  targetKbId: string,
  i: S.PullPatternsInput,
): Promise<S.PullPatternsResponse> {
  const targetPerm = await s.requireKbPermission(a, targetKbId, "kb:update");
  const sourcePerm = await s.requireKbPermission(a, i.sourceKbId, "kb:read");
  const targetKb = targetPerm.kb;
  const sourceKb = sourcePerm.kb;
  const dryRun = Boolean(i.dryRun);
  const overwrite = Boolean(i.overwrite);
  const allSourcePages = await s.listPagesForKb(sourceKb);
  const rawPrefix = i.prefix === undefined ? "patterns/" : i.prefix.trim();
  const candidates = allSourcePages.filter((p) => {
    if (!rawPrefix) {
      const low = p.path.toLowerCase();
      const t = p.type.toLowerCase();
      return (
        low.startsWith("patterns/") ||
        low.startsWith("concepts/") ||
        low.startsWith("wiki/patterns/") ||
        low.startsWith("wiki/concepts/") ||
        t === "pattern" ||
        t === "concept"
      );
    }
    const norm = rawPrefix.replaceAll("\\", "/").replace(/^\/+/u, "");
    const dir = norm.endsWith("/") ? norm : `${norm}/`;
    return p.path === norm || p.path.startsWith(dir);
  });
  const sourceSt = s.storageManager.getKbStorage(sourceKb.id);
  const targetSt = await s.storageManager.initializeKbStorage(targetKb.id);
  const existingTargetPaths = new Set(
    (await okf.listWikiConceptPaths(targetSt, "/")).map((p) =>
      p.replace(/^\/+/u, ""),
    ),
  );
  const activeDupIndex = [...(await s._getCachedDuplicateIndexForKb(targetKb))];
  const pulled: string[] = [];
  const skippedDuplicates: S.PullPatternSkipped[] = [];
  const blocked: S.PullPatternBlocked[] = [];
  const toWrite: Array<{ path: string; content: string }> = [];
  for (const cand of candidates) {
    const rawMd = await sourceSt.read(cand.path);
    const report = okf.sanitizePatternMarkdown(rawMd);
    if (report.blocked) {
      blocked.push({ page: cand.path, findings: report.findings });
      continue;
    }
    if (!overwrite && existingTargetPaths.has(cand.path)) {
      skippedDuplicates.push({
        page: cand.path,
        reason: "exists (target path already exists)",
      });
      continue;
    }
    const parsedPage = u.buildOkfPage(cand.path, report.sanitizedMarkdown);
    const dupRes = okf.checkDuplicateSafety(
      {
        path: cand.path,
        title: parsedPage.title,
        markdown: report.sanitizedMarkdown,
        aliases: parsedPage.aliases,
      },
      activeDupIndex,
    );
    if (!overwrite && dupRes.createSafety === "exists") {
      const top = dupRes.matches[0];
      skippedDuplicates.push({
        page: cand.path,
        reason: top ? `exists (matches ${top.path})` : "exists",
      });
      continue;
    }
    const finalMd = okf.repairOkfFrontmatter(
      report.sanitizedMarkdown,
      cand.path,
      okf.resolveConceptTypeLabel(targetKb.language),
    ).content;
    toWrite.push({ path: cand.path, content: finalMd });
    pulled.push(cand.path);
    activeDupIndex.push(
      okf.prepareDuplicateEntry({
        path: cand.path,
        title: parsedPage.title,
        description: parsedPage.description,
        tags: parsedPage.tags,
        aliases: parsedPage.aliases,
        body: okf.splitFrontmatter(finalMd).body,
      }),
    );
  }
  let commitSha: string | null | undefined;
  if (!dryRun && toWrite.length > 0) {
    const newCount = toWrite.filter(
      (e) => !existingTargetPaths.has(e.path),
    ).length;
    const projected = existingTargetPaths.size + newCount;
    if (s.config.kbMaxPages > 0 && projected > s.config.kbMaxPages) {
      throw new AppError(
        422,
        "unprocessable_entity",
        "Knowledge base page limit reached",
        {
          kbId: targetKb.id,
          pageCount: projected,
          maxPages: s.config.kbMaxPages,
        },
      );
    }
    const committed = await s._commitWikiBatch(
      targetKb,
      `Pull ${pulled.length} sanitized pattern(s) from ${sourceKb.id}`,
      { authorName: a.actorName },
      async (fs) => {
        for (const item of toWrite) await fs.write(item.path, item.content);
        await u.prependKbLogEntry(fs, {
          action: "pull-patterns",
          summary: `Pulled ${pulled.length} pattern(s) from \`${sourceKb.id}\` (${skippedDuplicates.length} skipped, ${blocked.length} blocked)`,
        });
      },
    );
    commitSha = committed.commitSha;
    const { pageCount } = await s.indexer.reindexKnowledgeBase(
      targetKb,
      targetSt,
    );
    await s.db.updateKnowledgeBase(targetKb.id, {
      pageCount,
      updatedAt: u.nextUpdatedAt(targetKb.updatedAt),
    });
    await s._invalidateKbMeta(targetKb.id, targetKb.workspaceId);
    await s._invalidatePageClaims(targetKb.id);
    await s._audit(
      a,
      targetKb.workspaceId,
      "pattern.pull",
      "knowledge_base",
      targetKb.id,
      {
        targetKbId: targetKb.id,
        sourceKbId: sourceKb.id,
        prefix: rawPrefix,
        pulledCount: pulled.length,
        skippedCount: skippedDuplicates.length,
        blockedCount: blocked.length,
        commitSha,
      },
      targetPerm,
    );
  }
  return u.clean({
    targetKbId: targetKb.id,
    sourceKbId: sourceKb.id,
    dryRun,
    pulled,
    skippedDuplicates,
    blocked,
    commitSha,
  });
}

export async function createProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: S.CreateProposalInput & { blockOnDlp?: boolean },
) {
  const r = await s.requireKbPermission(a, kbId, "page:write");
  const { kb } = r;
  const rel = u.normalizePagePath(i.path);
  const st = await s.storageManager.initializeKbStorage(kbId);
  const exMd = (await st.exists(rel)) ? await st.read(rel) : null;
  const baseVersionHash =
    i.baseVersionHash?.trim() || (exMd !== null ? u.sha256Hex(exMd) : null);
  const lintWarnings = await s._lintPage(kb, rel, i.markdown);
  const dlp = lintWarnings.filter((w) => w.code === "dlp_leak");
  if (i.blockOnDlp && dlp.length) {
    throw new AppError(
      422,
      "unprocessable_entity",
      `Proposal blocked by DLP guard (dlp_violation): ${dlp.map((w) => w.message).join("; ")}`,
      { reason: "dlp_violation", warnings: dlp },
    );
  }
  let preflightSummary: S.KbProposalPreflightSummary | null = null;
  const claimOps = i.claimOps?.length ? i.claimOps : null;
  if (claimOps) {
    try {
      const [cur, resolver] = await Promise.all([
        s.db.getPageClaims(kbId, rel),
        s.claimsService.createEvidenceResolver(kbId),
      ]);
      const claims = await okf.applyClaimOperations({
        claims: cur?.claims ?? [],
        operations: claimOps,
        resolver,
      });
      const prev: S.PageClaims = {
        schemaVersion: okf.CODE_CLAIMS_SCHEMA_VERSION,
        pageVersion: okf.hashConceptBody(i.markdown),
        claims,
      };
      const pre = await okf.runClaimsPreflight(
        okf.createMapClaimsPreflightStore([rel], new Map([[rel, prev]])),
        resolver,
      );
      preflightSummary = {
        totalClaims: claims.length,
        staleCount: pre.issues.filter((x) => x.kind === "stale").length,
        unresolvedCount: pre.issues.filter((x) => x.kind === "unresolved")
          .length,
      };
    } catch (err) {
      throw badRequest(
        err instanceof okf.EvidenceResourceError
          ? err.message
          : errorMessage(err),
      );
    }
  }
  const p = toPrincipal(a);
  const now = new Date().toISOString();
  const proposalId = u.makeId("prop", 14);
  const scenarioDef = okf.readScenario(
    okf.parseFrontmatterFields(i.markdown) ?? {},
  );
  let candidateBranch: string | null = null;
  let candidateCommitSha: string | null = null;
  let candidateBaseSha: string | null = null;
  if (scenarioDef && st instanceof okf.GitOkfStorage) {
    const rawSlug = path.posix
      .basename(rel, ".md")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 40);
    const branchSlug = rawSlug || `scn-${u.sha256Hex(rel).slice(0, 8)}`;
    const branchName = `okf/candidate/${branchSlug}/${proposalId}`;
    const prepared = u.preparePageEdit(
      exMd,
      i.markdown,
      rel,
      kb.language,
    ).content;
    const committed = await st.commitToCandidateBranch(
      branchName,
      "HEAD",
      { [rel]: prepared },
      u.clean({
        message: `Candidate proposal ${proposalId}: ${i.summary?.trim() || rel}`,
        authorName: a.actorName,
        authorEmail: p.email,
      }),
    );
    candidateBranch = committed.branch;
    candidateCommitSha = committed.commitSha;
    candidateBaseSha = committed.baseSha;
  }
  const proposal: S.KbProposal = {
    id: proposalId,
    kbId,
    workspaceId: kb.workspaceId,
    path: rel,
    title: u.buildOkfPage(rel, i.markdown).title,
    summary: i.summary?.trim() ?? "",
    status: "open",
    baseVersionHash,
    proposedMarkdown: i.markdown,
    diffText: d.buildUnifiedDiff(rel, exMd, i.markdown),
    lintWarnings,
    preflightSummary,
    proposerUserId: p.userId ?? null,
    proposerEmail: p.email ?? null,
    proposerKeyId: p.apiKeyId ?? null,
    proposerKind: p.kind,
    reviewerUserId: null,
    reviewerEmail: null,
    reviewNote: null,
    appliedCommitSha: null,
    candidateBranch,
    candidateCommitSha,
    candidateBaseSha,
    rebasedFromSha: null,
    reverifiedAt: null,
    createdAt: now,
    updatedAt: now,
    reviewedAt: null,
  };
  await s.db.createKbProposal(proposal, claimOps);
  await s._audit(
    a,
    kb.workspaceId,
    "proposal.create",
    "kb_proposal",
    proposal.id,
    {
      kbId,
      path: rel,
      lintWarningCount: lintWarnings.length,
      hasClaimOps: Boolean(claimOps),
      ...(candidateBranch ? { candidateBranch, candidateCommitSha } : {}),
    },
    r,
  );
  return { proposal };
}

const execFileAsync = promisify(execFile);

function withProposalLock<T>(
  s: KbService,
  kbId: string,
  pid: string,
  fn: () => Promise<T>,
): Promise<T> {
  return s.db.withAdvisoryLock(`proposal:${kbId}:${pid}`, fn);
}

function readBranchTipSha(
  rootDir: string,
  branch: string,
): Promise<string | null> {
  return execFileAsync(
    "git",
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
    {
      cwd: rootDir,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  ).then(
    ({ stdout }) => stdout.trim() || null,
    () => null,
  );
}

function proposalChangedError(
  message: string,
  details: Record<string, unknown>,
) {
  return new AppError(
    409,
    "proposal_changed" as unknown as ErrorCode,
    message,
    {
      code: "proposal_changed",
      ...details,
    },
  );
}

export async function rebaseProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
): Promise<S.RebaseProposalResult> {
  return withProposalLock(s, kbId, pid, async () => {
    const { r, proposal, claimOps } = await reviewBase(s, a, kbId, pid);
    const { kb } = r;
    const st = await s.storageManager.initializeKbStorage(kbId);
    if (!proposal.candidateBranch || !(st instanceof okf.GitOkfStorage)) {
      throw badRequest(
        `Proposal "${pid}" does not have an isolated candidate branch to rebase.`,
      );
    }
    const headBefore = (await st.getHeadSha()) ?? "";
    const previousBaseSha = proposal.candidateBaseSha ?? headBefore;
    const p = toPrincipal(a);
    const rebased = await st.rebaseCandidateBranch(
      proposal.candidateBranch,
      u.clean({ authorName: a.actorName, authorEmail: p.email }),
    );
    if (!rebased.rebased) {
      return {
        proposal,
        rebased: false,
        conflictFiles: rebased.conflictFiles,
        headSha: headBefore || rebased.baseSha,
        dependenciesCurrent: false,
      };
    }
    const rebasedMd =
      (await st.readFileAtBranch(proposal.candidateBranch, proposal.path)) ??
      proposal.proposedMarkdown;
    const mainMd = (await st.exists(proposal.path))
      ? await st.read(proposal.path)
      : null;
    const baseVersionHash = mainMd !== null ? u.sha256Hex(mainMd) : null;
    const lintWarnings = await s._lintPage(kb, proposal.path, rebasedMd);
    let dependenciesCurrent = await validateCandidate(s, kb, rebasedMd).then(
      () => true,
      () => false,
    );
    if (dependenciesCurrent && claimOps?.length) {
      dependenciesCurrent = await (async () => {
        const [cur, resolver] = await Promise.all([
          s.db.getPageClaims(kbId, proposal.path),
          s.claimsService.createEvidenceResolver(kbId),
        ]);
        const claims = await okf.applyClaimOperations({
          claims: cur?.claims ?? [],
          operations: claimOps,
          resolver,
        });
        const prev: S.PageClaims = {
          schemaVersion: okf.CODE_CLAIMS_SCHEMA_VERSION,
          pageVersion: okf.hashConceptBody(rebasedMd),
          claims,
        };
        const pre = await okf.runClaimsPreflight(
          okf.createMapClaimsPreflightStore(
            [proposal.path],
            new Map([[proposal.path, prev]]),
          ),
          resolver,
        );
        return pre.issues.length === 0;
      })().catch(() => false);
    }
    const now = u.nextUpdatedAt(proposal.updatedAt);
    const updated = await s.db.updateKbProposalRebase(kbId, pid, {
      baseVersionHash,
      proposedMarkdown: rebasedMd,
      diffText: d.buildUnifiedDiff(proposal.path, mainMd, rebasedMd),
      lintWarnings,
      candidateCommitSha: rebased.commitSha,
      candidateBaseSha: rebased.baseSha,
      rebasedFromSha: previousBaseSha || null,
      reverifiedAt: dependenciesCurrent ? now : null,
      updatedAt: now,
    });
    if (!updated) {
      throw proposalChangedError(
        `Proposal "${pid}" is no longer open; refresh proposal state before retrying.`,
        { reason: "proposal_changed", proposalId: pid },
      );
    }
    await s._audit(
      a,
      kb.workspaceId,
      "proposal.rebase",
      "kb_proposal",
      pid,
      {
        kbId,
        path: proposal.path,
        candidateBranch: proposal.candidateBranch,
        rebasedFromSha: previousBaseSha || null,
        candidateBaseSha: rebased.baseSha,
        candidateCommitSha: rebased.commitSha,
        dependenciesCurrent,
      },
      r,
    );
    return {
      proposal: updated,
      rebased: true,
      conflictFiles: [],
      headSha: rebased.baseSha,
      dependenciesCurrent,
    };
  });
}

export async function listProposalsImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  q: ParsedPaginationQuery & { status?: string },
): Promise<S.KbProposalListResponse> {
  await s.requireKbPermission(a, kbId, "kb:read");
  const valid = new Set<S.KbProposalStatus>([
    "open",
    "approved",
    "rejected",
    "superseded",
  ]);
  let status: S.KbProposalStatus | undefined;
  if (q.status && q.status !== "all") {
    if (!valid.has(q.status as S.KbProposalStatus))
      throw badRequest(`Invalid proposal status filter "${q.status}".`);
    status = q.status as S.KbProposalStatus;
  }
  const [{ items, total }, openCount] = await Promise.all([
    s.db.listKbProposals(kbId, {
      limit: q.pageSize,
      offset: q.offset,
      sortBy: q.sortBy ?? "createdAt",
      sortOrder: q.sortOrder,
      q: q.q,
      status,
    }),
    s.db.countOpenKbProposals(kbId),
  ]);
  return {
    items,
    pagination: buildPaginationMeta(total, q.offset, q.pageSize),
    openCount,
  };
}

async function reviewBase(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
) {
  const r = await s.requireKbPermission(a, kbId, "page:write");
  const rec = await s.db.getKbProposal(kbId, pid);
  if (!rec) throw notFound(`Proposal "${pid}" not found.`);
  if (rec.proposal.status !== "open")
    throw conflict(`Proposal "${pid}" is already ${rec.proposal.status}.`);
  return { r, ...rec };
}

async function saveStatus(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
  status: "approved" | "rejected",
  note: string | undefined,
  sha: string | null,
  now: string,
) {
  const p = toPrincipal(a);
  const upd = await s.db.updateKbProposalStatus(kbId, pid, {
    status,
    reviewerUserId: p.userId ?? null,
    reviewerEmail: p.email ?? null,
    reviewNote: note?.trim() || null,
    appliedCommitSha: sha,
    reviewedAt: now,
    updatedAt: now,
  });
  if (!upd) {
    throw proposalChangedError(
      `Proposal "${pid}" is no longer open; refresh proposal state before retrying.`,
      { reason: "proposal_changed", proposalId: pid },
    );
  }
  return upd;
}

export async function approveProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
  i: S.ReviewProposalInput = {},
) {
  return withProposalLock(s, kbId, pid, async () => {
    const { r, proposal, claimOps } = await reviewBase(s, a, kbId, pid);
    const { kb } = r;
    if (
      (i.expectedCandidateCommitSha &&
        proposal.candidateCommitSha !== i.expectedCandidateCommitSha) ||
      (i.expectedUpdatedAt && proposal.updatedAt !== i.expectedUpdatedAt)
    ) {
      throw proposalChangedError(
        "Proposal has been updated since you opened it; refresh and review the latest diff before approving.",
        {
          reason: "proposal_changed",
          currentCandidateCommitSha: proposal.candidateCommitSha ?? null,
          currentUpdatedAt: proposal.updatedAt,
        },
      );
    }
    const st = await s.storageManager.initializeKbStorage(kbId);
    const exists = await st.exists(proposal.path);
    s._assertKbPageLimit(kb, exists);
    const current = exists ? await st.read(proposal.path) : null;
    const curHash = current !== null ? u.sha256Hex(current) : null;
    const hasCandidateBranch = Boolean(proposal.candidateBranch);
    if (hasCandidateBranch) {
      if (!(st instanceof okf.GitOkfStorage)) {
        throw proposalChangedError(
          "Candidate branch is no longer available; refresh proposal state before approving.",
          {
            reason: "candidate_branch_missing",
            candidateBranch: proposal.candidateBranch,
            currentCandidateCommitSha: proposal.candidateCommitSha ?? null,
            currentUpdatedAt: proposal.updatedAt,
          },
        );
      }
      const branchExists = (
        await st.listBranches(proposal.candidateBranch!)
      ).includes(proposal.candidateBranch!);
      const branchTipSha = branchExists
        ? await readBranchTipSha(st.rootDir, proposal.candidateBranch!)
        : null;
      if (!branchExists || !branchTipSha) {
        throw proposalChangedError(
          "Candidate branch is no longer available; refresh proposal state before approving.",
          {
            reason: "candidate_branch_missing",
            candidateBranch: proposal.candidateBranch,
            currentCandidateCommitSha: proposal.candidateCommitSha ?? null,
            currentUpdatedAt: proposal.updatedAt,
          },
        );
      }
      if (
        proposal.candidateCommitSha &&
        branchTipSha !== proposal.candidateCommitSha
      ) {
        throw proposalChangedError(
          "Candidate branch tip has changed; refresh proposal state before approving.",
          {
            reason: "candidate_branch_diverged",
            candidateBranch: proposal.candidateBranch,
            expectedCandidateCommitSha: proposal.candidateCommitSha,
            currentCandidateCommitSha: branchTipSha,
            currentUpdatedAt: proposal.updatedAt,
          },
        );
      }
      const currentHeadSha = await st.getHeadSha();
      if (
        !i.force &&
        proposal.candidateBaseSha &&
        currentHeadSha &&
        proposal.candidateBaseSha !== currentHeadSha
      ) {
        throw new AppError(
          409,
          "rebase_required" as unknown as ErrorCode,
          `Candidate branch "${proposal.candidateBranch}" is behind main HEAD (${currentHeadSha.slice(0, 12)} vs ${proposal.candidateBaseSha.slice(0, 12)}); rebase required before approving.`,
          {
            code: "rebase_required",
            reason: "rebase_required",
            candidateBranch: proposal.candidateBranch,
            candidateBaseSha: proposal.candidateBaseSha,
            currentHeadSha,
          },
        );
      }
    }
    if (!i.force && proposal.baseVersionHash !== curHash) {
      throw new PageVersionConflictError(
        409,
        `Version conflict: page "${proposal.path}" has been modified since this proposal was created.`,
        curHash,
      );
    }
    await validateCandidate(s, kb, proposal.proposedMarkdown);
    const now = new Date().toISOString();
    const finalMd = u.preparePageEdit(
      current,
      proposal.proposedMarkdown,
      proposal.path,
      kb.language,
    ).content;
    const cs = claimOps?.length
      ? await s._reconcileClaimsForSync(
          kbId,
          proposal.path,
          claimOps,
          finalMd,
          `okf-kb/human/${a.actorName}`,
          now,
        )
      : null;
    let commitSha: string | null;
    if (hasCandidateBranch && st instanceof okf.GitOkfStorage) {
      const merged = await st
        .mergeCandidateBranch(
          proposal.candidateBranch!,
          proposal.candidateBaseSha ?? undefined,
          u.clean({
            message: `Approve proposal ${pid}: ${proposal.summary || proposal.path}`,
            authorName: a.actorName,
            authorEmail: toPrincipal(a).email,
            force: i.force,
          }),
        )
        .catch((err: unknown) => {
          const msg = errorMessage(err);
          if (msg.startsWith("rebase_required:")) {
            throw new AppError(
              409,
              "rebase_required" as unknown as ErrorCode,
              msg,
              {
                code: "rebase_required",
                reason: "rebase_required",
                candidateBranch: proposal.candidateBranch,
                candidateBaseSha: proposal.candidateBaseSha,
              },
            );
          }
          if (msg.includes("does not exist")) {
            throw proposalChangedError(
              "Candidate branch is no longer available; refresh proposal state before approving.",
              {
                reason: "candidate_branch_missing",
                candidateBranch: proposal.candidateBranch,
                currentCandidateCommitSha: proposal.candidateCommitSha ?? null,
                currentUpdatedAt: proposal.updatedAt,
              },
            );
          }
          throw err;
        });
      commitSha = merged.commitSha;
      s.storageManager.setHeadSha(kbId, commitSha);
      if (cs) {
        const synced = await s._commitWikiBatch(
          kb,
          `Sync claims for proposal ${pid}: ${proposal.path}`,
          u.clean({
            authorName: a.actorName,
            authorEmail: toPrincipal(a).email,
          }),
          async (fs) => {
            await okf.synchronizeClaimSources(fs, cs.resByPage, "/");
            await okf.synchronizeClaimsVerification(
              okf.createStorageVerificationPageStore(fs, "/"),
              cs.verByPage,
            );
          },
        );
        commitSha = synced.commitSha ?? commitSha;
      }
    } else {
      const committed = await s._commitWikiBatch(
        kb,
        `Approve proposal ${pid}: ${proposal.summary || proposal.path}`,
        u.clean({ authorName: a.actorName, authorEmail: toPrincipal(a).email }),
        async (fs) => {
          await fs.write(proposal.path, finalMd);
          if (cs) {
            await okf.synchronizeClaimSources(fs, cs.resByPage, "/");
            await okf.synchronizeClaimsVerification(
              okf.createStorageVerificationPageStore(fs, "/"),
              cs.verByPage,
            );
          }
        },
      );
      commitSha = committed.commitSha;
    }
    const storedMd = await st.read(proposal.path);
    await s.indexer.indexPage(kb, proposal.path, storedMd);
    await s._refreshKbPageCount(kbId, kb.workspaceId);
    await s._invalidatePageClaims(kbId, proposal.path);
    const updated = await saveStatus(
      s,
      a,
      kbId,
      pid,
      "approved",
      i.note,
      commitSha,
      now,
    );
    await s._audit(
      a,
      kb.workspaceId,
      "proposal.approve",
      "kb_proposal",
      pid,
      {
        kbId,
        path: proposal.path,
        appliedCommitSha: commitSha,
        forced: Boolean(i.force),
        ...(proposal.candidateBranch
          ? { candidateBranch: proposal.candidateBranch }
          : {}),
      },
      r,
    );
    return { proposal: updated, page: u.buildOkfPage(proposal.path, storedMd) };
  });
}

export async function rejectProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
  i: S.ReviewProposalInput = {},
) {
  return withProposalLock(s, kbId, pid, async () => {
    const { r, proposal } = await reviewBase(s, a, kbId, pid);
    const updated = await saveStatus(
      s,
      a,
      kbId,
      pid,
      "rejected",
      i.note,
      null,
      new Date().toISOString(),
    );
    if (proposal.candidateBranch) {
      const st = await s.storageManager.initializeKbStorage(kbId);
      if (st instanceof okf.GitOkfStorage) {
        await st
          .deleteCandidateBranch(proposal.candidateBranch)
          .catch(() => undefined);
      }
    }
    await s._audit(
      a,
      r.kb.workspaceId,
      "proposal.reject",
      "kb_proposal",
      pid,
      {
        kbId,
        path: proposal.path,
        reviewNote: i.note?.trim() || null,
        ...(proposal.candidateBranch
          ? { deletedCandidateBranch: proposal.candidateBranch }
          : {}),
      },
      r,
    );
    return { proposal: updated };
  });
}

export async function checkDiffDriftImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: S.CheckDiffRequest,
): Promise<S.CheckDiffResponse> {
  const { kb } = await s.requireKbPermission(a, kbId, "kb:read");
  const parsed = d.mergeDiffFiles(i.gitDiff, i.changedFiles);
  const checkedFiles = parsed.map((e) => e.path);
  if (!parsed.length)
    return {
      kbId: kb.id,
      kbName: kb.name,
      checkedFiles: [],
      affectedPages: [],
      affectedScenarios: [],
      hasDrift: false,
      totalAffectedPages: 0,
      totalAffectedClaims: 0,
    };
  const [pages, allClaims, sources] = await Promise.all([
    s.listPagesForKb(kb),
    s.db.listKbPageClaims(kb.id),
    s.db.listDataSources(kb.id).then(okf.snapshotSources),
  ]);
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const affectedPages: S.DiffAffectedPage[] = [];
  for (const pp of new Set([...byPath.keys(), ...allClaims.keys()])) {
    const sum = byPath.get(pp);
    const affectedClaims: S.DiffAffectedClaim[] = [];
    const seen = new Set<string>();
    for (const cl of allClaims.get(pp)?.claims ?? []) {
      for (const ev of cl.evidence) {
        const uri = okf.canonicalEvidence(ev.resource, sources);
        if (!okf.matchesRepository(uri, i.repository)) continue;
        const pev = d.parseEvidenceFileAndRange(uri);
        if (!pev) continue;
        for (const ch of parsed) {
          if (!d.pathsMatch(pev.path, ch.path)) continue;
          const ov =
            pev.range && ch.hunks.length
              ? ch.hunks.some(
                  (h) => h.start <= pev.range!.end && h.end >= pev.range!.start,
                )
              : false;
          const reason: S.DiffAffectedClaim["reason"] | null = ch.deleted
            ? "file_deleted"
            : pev.range && ch.hunks.length
              ? ov
                ? "line_overlap"
                : null
              : "file_changed";
          const key = reason ? `${cl.id}::${ev.resource}::${reason}` : "";
          if (reason && !seen.has(key)) {
            seen.add(key);
            affectedClaims.push({
              claimId: cl.id,
              statement: cl.statement,
              evidenceUri: ev.resource,
              reason,
            });
          }
        }
      }
    }
    const matchedSources = Array.from(
      new Set(
        (sum?.sources ?? [])
          .filter((src) => {
            if (src.id?.startsWith(okf.SCENE_SOURCE_PREFIX)) return false;
            const uri = okf.canonicalEvidence(src.resource, sources);
            if (!okf.matchesRepository(uri, i.repository)) return false;
            const ps = d.parseEvidenceFileAndRange(uri);
            return Boolean(
              ps && parsed.some((c) => d.pathsMatch(ps.path, c.path)),
            );
          })
          .map((src) => okf.canonicalEvidence(src.resource, sources)),
      ),
    );
    if (!affectedClaims.length && !matchedSources.length) continue;
    const status = sum?.status ?? "draft";
    const verifiedCount = sum?.verified.length ?? 0;
    const prot =
      kb.protectStablePages === true &&
      (status === "stable" || verifiedCount > 0);
    const suggestedAction = affectedClaims.some(
      (x) => x.reason === "file_deleted",
    )
      ? "Source file deleted — inspect claims with kb_inspect_page_claims, retract or re-anchor evidence, and submit an update via kb_propose_page."
      : affectedClaims.length
        ? prot
          ? "Protected page has drifted claims — inspect with kb_inspect_page_claims and submit a proposal via kb_propose_page."
          : "Inspect drifted claims with kb_inspect_page_claims and update documentation and claims."
        : "Referenced source file changed — verify page accuracy and update claims if behavior changed.";
    affectedPages.push({
      path: pp,
      title: sum?.title ?? path.posix.basename(pp, ".md"),
      status,
      verifiedCount,
      affectedClaims,
      matchedSources,
      suggestedAction,
    });
  }
  affectedPages.sort(
    (x, y) =>
      y.affectedClaims.length - x.affectedClaims.length ||
      x.path.localeCompare(y.path),
  );
  const totalAffectedPages = affectedPages.length;
  const totalAffectedClaims = affectedPages.reduce(
    (acc, x) => acc + x.affectedClaims.length,
    0,
  );
  const hasDrift = totalAffectedPages > 0;
  const impacted = new Set(affectedPages.map((p) => p.path));
  const affectedScenarios = pages.flatMap((p) => {
    if (!p.scenario) return [];
    const matches = [
      ...new Set(
        [
          p.path,
          p.scenario.domain,
          ...p.scenario.steps.map((s) => s.page),
        ].filter((v) => impacted.has(v)),
      ),
    ];
    return matches.length
      ? [
          {
            path: p.path,
            title: p.title,
            domain: byPath.get(p.scenario.domain)?.title ?? p.scenario.domain,
            owner: p.scenario.owner,
            affectedPages: matches,
          },
        ]
      : [];
  });
  const prompt =
    i.includePrompt && hasDrift
      ? d.buildDriftRepairPrompt(kb, checkedFiles, affectedPages)
      : undefined;
  return u.clean({
    kbId: kb.id,
    kbName: kb.name,
    checkedFiles,
    affectedPages,
    hasDrift,
    totalAffectedPages,
    totalAffectedClaims,
    affectedScenarios,
    repairPrompt:
      prompt && affectedScenarios.length
        ? [
            prompt,
            "",
            "Review the affected scenarios against current sources:",
            ...affectedScenarios.map(
              (r) =>
                `- ${r.domain} / ${r.title} (${r.path}, ${r.owner}): ${r.affectedPages.join(", ")}`,
            ),
          ].join("\n")
        : prompt,
  });
}
