import path from "node:path";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../../lib/pagination.js";
import {
  AppError,
  badRequest,
  conflict,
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
  toPrincipal,
  type WorkspaceOverview,
} from "./types.js";

export async function createFaqFromFeedbackImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  i: CreateFaqFromFeedbackInput,
) {
  const { db, cache } = s;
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
    question,
    answer: i.answer,
    similarQuestions: i.similarQuestions,
    sourcePage: i.sourcePage ?? fb.targetPage ?? undefined,
    tags: i.tags ?? fb.tags,
  });
  await cache.delete(`faqs:enabled:${kbId}`);
  let feedback = fb;
  if (i.resolveFeedback !== false) {
    const now = new Date().toISOString();
    const note = `Resolved via FAQ ${faq.id}`;
    const comment = fb.comment?.trim()
      ? `${fb.comment.trim()} (${note})`
      : note;
    const targetKbId = fb.targetKbId ?? kb.id;
    const patch = {
      governanceStatus: "resolved" as const,
      comment,
      updatedAt: now,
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
): Promise<WorkspaceOverview> {
  const { db, cache, claimsService: cs } = s;
  await s.authService.assertWorkspacePermission(a, wsId, "workspace:read");
  const workspace = await db.getWorkspace(wsId);
  if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
  const allow = toPrincipal(a).allowedKbIds;
  const allowSet = allow != null ? new Set(allow) : null;
  const [allKbs, members, apiKeys, aggs] = await Promise.all([
    db.listKnowledgeBases(wsId),
    db.listWorkspaceMembers(wsId),
    db.listApiKeys(wsId),
    db.getWorkspaceKbAggregates(wsId),
  ]);
  const kbs = await Promise.all(
    (allowSet ? allKbs.filter((kb) => allowSet.has(kb.id)) : allKbs).map(
      async (kb) => {
        const agg = aggs.get(kb.id);
        const claimIssueCount =
          agg && agg.claimsPageCount > 0
            ? await cache.getOrSet(
                `claims-issues-count:${kb.id}:${await s.getKbVersionTag(kb)}:${agg.sourcesDigest}:${agg.claimsDigest}`,
                async () => (await cs.inspectKbClaims(kb.id)).issues.length,
              )
            : 0;
        const pageCount = kb.pageCount ?? 0;
        return {
          ...kb,
          pageCount,
          stats: {
            pageCount,
            sourceCount: agg?.sourceCount ?? 0,
            claimIssueCount,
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
  await s.requireKbPermission(a, kbId, apply ? "page:write" : "kb:read");
  const targetPath = u.normalizePagePath(i.targetPath);
  if (!i.staleClaim.trim()) throw badRequest("staleClaim must not be empty.");
  if (!i.newFact.trim()) throw badRequest("newFact must not be empty.");
  const st = s.storageManager.getKbStorage(kbId);
  const pages = await Promise.all(
    (await okf.listWikiConceptPaths(st, "/")).map(async (fp) => {
      const markdown = await st.read(fp);
      return {
        path: fp.replace(/^\/+/u, ""),
        markdown,
        versionHash: u.sha256Hex(markdown),
      };
    }),
  );
  const plan = okf.planTriStateFactSweep({
    targetPath,
    staleClaim: i.staleClaim,
    newFact: i.newFact,
    pages,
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
  const exPages = new Set(
    (await okf.listWikiConceptPaths(st, "/")).map((p) =>
      p.replace(/^\/+/u, ""),
    ),
  );
  exPages.add(rel);
  const lintWarnings = okf.lintOkfPage(rel, i.markdown, {
    existingPages: exPages,
  });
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
  const proposal: S.KbProposal = {
    id: u.makeId("prop", 14),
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
    },
    r,
  );
  return { proposal };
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
  if (!upd) throw notFound(`Proposal "${pid}" not found.`);
  return upd;
}

export async function approveProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
  i: S.ReviewProposalInput = {},
) {
  const { r, proposal, claimOps } = await reviewBase(s, a, kbId, pid);
  const { kb } = r;
  const st = await s.storageManager.initializeKbStorage(kbId);
  const exists = await st.exists(proposal.path);
  s._assertKbPageLimit(kb, exists);
  const curHash = exists ? u.sha256Hex(await st.read(proposal.path)) : null;
  if (!i.force && proposal.baseVersionHash !== curHash) {
    throw new PageVersionConflictError(
      409,
      `Version conflict: page "${proposal.path}" has been modified since this proposal was created.`,
      curHash,
    );
  }
  const now = new Date().toISOString();
  const finalMd = okf.repairOkfFrontmatter(
    proposal.proposedMarkdown,
    proposal.path,
    okf.resolveConceptTypeLabel(kb.language),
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
  const { commitSha } = await s._commitWikiBatch(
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
    },
    r,
  );
  return { proposal: updated, page: u.buildOkfPage(proposal.path, storedMd) };
}

export async function rejectProposalImpl(
  s: KbService,
  a: AuthActor,
  kbId: string,
  pid: string,
  i: S.ReviewProposalInput = {},
) {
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
  await s._audit(
    a,
    r.kb.workspaceId,
    "proposal.reject",
    "kb_proposal",
    pid,
    { kbId, path: proposal.path, reviewNote: i.note?.trim() || null },
    r,
  );
  return { proposal: updated };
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
      hasDrift: false,
      totalAffectedPages: 0,
      totalAffectedClaims: 0,
    };
  const [pages, allClaims] = await Promise.all([
    s.listPagesForKb(kb),
    s.db.listKbPageClaims(kb.id),
  ]);
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const affectedPages: S.DiffAffectedPage[] = [];
  for (const pp of new Set([...byPath.keys(), ...allClaims.keys()])) {
    const sum = byPath.get(pp);
    const affectedClaims: S.DiffAffectedClaim[] = [];
    const seen = new Set<string>();
    for (const cl of allClaims.get(pp)?.claims ?? []) {
      for (const ev of cl.evidence) {
        const pev = d.parseEvidenceFileAndRange(ev.resource);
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
            const ps = d.parseEvidenceFileAndRange(src.resource);
            return Boolean(
              ps && parsed.some((c) => d.pathsMatch(ps.path, c.path)),
            );
          })
          .map((src) => src.resource),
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
  return u.clean({
    kbId: kb.id,
    kbName: kb.name,
    checkedFiles,
    affectedPages,
    hasDrift,
    totalAffectedPages,
    totalAffectedClaims,
    repairPrompt:
      i.includePrompt && hasDrift
        ? d.buildDriftRepairPrompt(kb, checkedFiles, affectedPages)
        : undefined,
  });
}
