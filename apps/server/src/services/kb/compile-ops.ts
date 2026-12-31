import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  compileKnowledgeBaseWithAgent,
  type SourceDescriptor,
  type WikiCompilerPorts,
  type WikiPlan,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { redactUrlSecrets } from "../../connectors/external/index.js";
import { workspaceSystemPrincipal } from "../auth.js";
import { badRequest, errorMessage } from "../errors.js";
import type { KbService } from "../kb-service.js";
import { readSourceDocumentWithRetry } from "../storage-manager.js";
import {
  type AutoScenarioGenerationResult,
  autoGenerateScenariosForKb,
  resolveAutoScenarioOutcome,
} from "./auto-scenario-ops.js";
import * as u from "./text-utils.js";
import type { TriggerCompileParams } from "./types.js";

async function reconcileClaims(
  s: KbService,
  kbId: string,
  page: string,
  ops: readonly S.ClaimOperation[],
  ver: string,
  actor: string,
) {
  try {
    await s.claimsService.reconcilePageClaims(kbId, page, ops, ver, actor);
  } catch {
    for (const op of ops) {
      try {
        await s.claimsService.reconcilePageClaims(kbId, page, [op], ver, actor);
      } catch (err) {
        s._warn("claims_operation_skipped", {
          kbId,
          page,
          op: op.op,
          error: errorMessage(err),
        });
      }
    }
  }
}

export async function finalizeKbBundle(
  s: KbService,
  kb: S.KnowledgeBase,
  o: {
    initialProvenance: Awaited<
      ReturnType<typeof okf.snapshotGeneratedProvenance>
    >;
    language: string;
    producerActor: string;
    commitMessage: string;
    logAction?: string;
    logSummary?: string;
  },
) {
  const { db, claimsService: cs, storageManager: sm, indexer } = s;
  const st = await sm.initializeKbStorage(kb.id);
  const [resByPage, allClaims, { pages, issues }] = await Promise.all([
    cs.collectSourceResourcesByPage(kb.id),
    db.listKbPageClaims(kb.id),
    cs.inspectKbClaims(kb.id),
  ]);
  const now = new Date().toISOString();
  const issuePages = new Set(issues.map((i) => i.page));
  const verByPage = new Map<string, okf.ClaimsVerificationEvent>();
  for (const { page } of pages) {
    const record = allClaims.get(page);
    if (!record?.claims.length || issuePages.has(page)) continue;
    const path = `/${page}`;
    const bodyHash = okf.hashConceptBody(await st.read(path));
    if (bodyHash !== record.pageVersion) continue;
    const prior = o.initialProvenance.get(path);
    const generatedAt =
      prior?.bodyHash === bodyHash ? prior.generated?.at : now;
    const verification = {
      by: record.verification?.by ?? o.producerActor,
      at: record.verification?.at ?? now,
    };
    if (
      verification.by.startsWith("okf-kb/") &&
      (okf.parseOkfTimestampMs(verification.at) ?? 0) <
        (okf.parseOkfTimestampMs(generatedAt) ?? 0)
    ) {
      const checked = { by: o.producerActor, at: now };
      await db.upsertPageClaims(kb.id, page, {
        ...record,
        verification: checked,
      });
      verByPage.set(path, checked);
    } else {
      verByPage.set(path, verification);
    }
  }
  let lintWarnings: okf.OkfLintWarning[] = [];
  const { revision } = await st.runBatch(
    o.commitMessage,
    async (fs) => {
      await okf.synchronizeClaimSources(fs, resByPage, "/");
      await okf.synchronizeClaimsVerification(
        okf.createStorageVerificationPageStore(fs, "/"),
        verByPage,
      );
      await okf.finalizeGeneratedProvenance(
        fs,
        o.initialProvenance,
        now,
        o.producerActor,
        { rootPath: "/" },
      );
      await okf.synchronizeWikiIndexes(fs, {
        rootPath: "/",
        labels: okf.resolveIndexLabels(o.language),
        conceptType: okf.resolveConceptTypeLabel(o.language),
      });
      const rep = await okf.lintOkfBundle(fs, { rootPath: "/" });
      lintWarnings = rep.warnings;
      const summary = `${o.logSummary ?? o.commitMessage} — ${rep.pageCount} total page(s), ${lintWarnings.length} lint warning(s)`;
      await u.prependKbLogEntry(fs, {
        at: now,
        action: o.logAction ?? "finalize",
        summary,
      });
    },
    { authorName: "OKF KB Compiler" },
  );
  const revisionSha = revision?.sha ?? (await st.getHeadSha());
  if (revisionSha) sm.setHeadSha(kb.id, revisionSha);
  const { pageCount, sectionCount } = await indexer.reindexKnowledgeBase(
    kb,
    st,
  );
  await db.updateKnowledgeBase(kb.id, {
    pageCount,
    updatedAt: new Date().toISOString(),
  });
  await s._invalidateKbMeta(kb.id, kb.workspaceId);
  await s._invalidatePageClaims(kb.id);
  return { revisionSha, pageCount, sectionCount, lintWarnings };
}

async function buildRepoExplorer(
  s: KbService,
  kbId: string,
  sources: readonly S.DataSource[],
) {
  const repos: Array<{
    sourceId: string;
    root: string;
    files: Array<{ path: string; bytes?: number }>;
  }> = [];
  for (const src of sources) {
    if (src.status !== "ready" || src.type !== "git") continue;
    const resolved =
      typeof src.metadata.repoRoot === "string"
        ? null
        : await readSourceDocumentWithRetry(s.db, s.storageManager, kbId, src);
    const effective = resolved?.source ?? src;
    const rawRoot =
      typeof effective.metadata.repoRoot === "string"
        ? effective.metadata.repoRoot
        : resolved?.document.repoRoot;
    const root = rawRoot ? await realpath(rawRoot).catch(() => null) : null;
    if (!root) continue;
    const files: Array<{ path: string; bytes?: number }> = Array.isArray(
      effective.metadata.fileManifest,
    )
      ? effective.metadata.fileManifest.flatMap((i) => {
          const r =
            typeof i === "object" && i ? (i as Record<string, unknown>) : null;
          const p =
            typeof r?.path === "string"
              ? u.sanitizeRepoRelativePath(r.path)
              : null;
          return p
            ? [
                u.clean({
                  path: p,
                  bytes: typeof r?.bytes === "number" ? r.bytes : undefined,
                }),
              ]
            : [];
        })
      : Array.isArray(effective.metadata.files)
        ? effective.metadata.files.flatMap((i) => {
            const p =
              typeof i === "string" ? u.sanitizeRepoRelativePath(i) : null;
            return p ? [{ path: p }] : [];
          })
        : await u.walkRepoFilesSafe(root, s.config.maxGitFiles);
    repos.push({ sourceId: effective.id, root, files });
  }
  const pick = (id?: string) => {
    if (!id) return repos;
    const t = id.trim();
    const m = repos.filter(
      (r) => r.sourceId === t || t.startsWith(`${r.sourceId}::`),
    );
    if (!m.length) throw new Error(`Git repository source not found: ${id}`);
    return m;
  };
  return {
    listRepoFiles: async (
      i: Parameters<NonNullable<WikiCompilerPorts["listRepoFiles"]>>[0] = {},
    ) => {
      const dir = i.dir?.trim() ? u.assertSafeRepoDir(i.dir) : undefined;
      const match = i.pattern?.trim()
        ? u.buildRepoPatternMatcher(i.pattern.trim())
        : undefined;
      const limit = Math.min(500, Math.max(1, Math.floor(i.limit ?? 200)));
      const matched = pick(i.sourceId).flatMap((r) =>
        r.files
          .filter(
            (e) =>
              (!dir || e.path === dir || e.path.startsWith(`${dir}/`)) &&
              (!match || match(e.path)),
          )
          .map((e) =>
            u.clean({ sourceId: r.sourceId, path: e.path, bytes: e.bytes }),
          ),
      );
      return {
        files: matched.slice(0, limit),
        total: matched.length,
        truncated: matched.length > limit,
      };
    },
    readRepoFile: async (
      i: Parameters<NonNullable<WikiCompilerPorts["readRepoFile"]>>[0],
    ) => {
      const cleanPath = u.assertSafeRepoRelativePath(i.path);
      const targets = pick(i.sourceId);
      if (!targets.length)
        throw new Error("No ingested Git repositories available for KB.");
      let found: { sourceId: string; realPath: string } | null = null;
      let secErr: Error | null = null;
      for (const r of targets) {
        const abs = path.resolve(r.root, cleanPath);
        if (abs !== r.root && !abs.startsWith(`${r.root}${path.sep}`)) {
          secErr = new Error(`Path traversal rejected: ${i.path}`);
          continue;
        }
        const real = await realpath(abs).catch(() => null);
        if (!real) continue;
        if (!real.startsWith(`${r.root}${path.sep}`)) {
          secErr = new Error(`Symlink escapes repository root: ${i.path}`);
          continue;
        }
        if (
          !u.sanitizeRepoRelativePath(
            path.relative(r.root, real).replaceAll("\\", "/"),
          )
        ) {
          secErr = new Error(`Forbidden repository path rejected: ${i.path}`);
          continue;
        }
        if ((await stat(real).catch(() => null))?.isFile()) {
          found = { sourceId: r.sourceId, realPath: real };
          break;
        }
      }
      if (!found)
        throw secErr ?? new Error(`Repository file not found: ${cleanPath}`);
      const text = await Bun.file(found.realPath).text();
      const lines = text ? text.split(/\r?\n/u) : [];
      const totalLines = lines.length;
      if (!totalLines)
        return {
          sourceId: found.sourceId,
          path: cleanPath,
          content: "",
          totalLines: 0,
          startLine: 1,
          endLine: 0,
        };
      const startLine = Math.max(1, Math.floor(i.startLine ?? 1));
      if (startLine > totalLines)
        return {
          sourceId: found.sourceId,
          path: cleanPath,
          content: "",
          totalLines,
          startLine,
          endLine: totalLines,
        };
      const endLine = Math.min(
        totalLines,
        startLine + 399,
        Math.max(
          startLine,
          i.endLine !== undefined ? Math.floor(i.endLine) : startLine + 199,
        ),
      );
      return {
        sourceId: found.sourceId,
        path: cleanPath,
        content: lines.slice(startLine - 1, endLine).join("\n"),
        totalLines,
        startLine,
        endLine,
      };
    },
  };
}

export async function buildSourceCatalog(
  s: KbService,
  kbId: string,
  sources: readonly S.DataSource[],
) {
  const descriptors: SourceDescriptor[] = [];
  const readers = new Map<string, () => Promise<string>>();
  for (const src of sources) {
    if (src.status !== "ready") continue;
    const resolved = await readSourceDocumentWithRetry(
      s.db,
      s.storageManager,
      kbId,
      src,
    );
    if (!resolved) continue;
    const { source: effective, document: stored } = resolved;
    if (
      effective.type === "git" &&
      stored.repoRoot &&
      Array.isArray(effective.metadata.files) &&
      effective.metadata.files.length
    ) {
      const root = stored.repoRoot;
      for (const rel of effective.metadata.files
        .filter((x): x is string => typeof x === "string")
        .slice(0, 20)) {
        const id = `${effective.id}::${rel}`;
        descriptors.push({
          id,
          title: rel,
          kind: "git",
          path: rel,
          uri: `repo://${rel}`,
          mimeType: "text/plain",
        });
        readers.set(id, () => Bun.file(path.join(root, rel)).text());
      }
      continue;
    }
    const mimeType =
      typeof effective.metadata.mimeType === "string"
        ? effective.metadata.mimeType
        : "text/markdown";
    descriptors.push({
      id: effective.id,
      title: effective.name,
      kind: effective.type,
      uri: effective.uri,
      mimeType,
      charCount: stored.markdown.length,
      pageCount: stored.pages.length,
    });
    readers.set(effective.id, async () => stored.markdown);
  }
  return { descriptors, readers };
}

export async function executeCompileJobInner(
  s: KbService,
  initJob: S.CompileJob,
  kb: S.KnowledgeBase,
  params: TriggerCompileParams,
  jobStart: number,
) {
  const { db, jobQueue: jq, claimsService: cs } = s;
  let job: S.CompileJob = {
    ...initJob,
    status: "planning",
    progress: 5,
    currentStep: "planning",
    message: "Preparing knowledge base compilation",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const saveJob = async (patch: Partial<S.CompileJob>) => {
    job = { ...job, ...patch, updatedAt: new Date().toISOString() };
    await db.upsertCompileJob(job);
    await jq.publishEvent({
      jobId: job.id,
      kbId: kb.id,
      status: job.status,
      progress: job.progress,
      message: job.message,
    });
  };
  await saveJob({});
  const storedOpts = await db.getCompileJobOptions(job.id);
  const autoGenerateScenarios = Boolean(
    params.autoGenerateScenarios ?? storedOpts.autoGenerateScenarios,
  );
  const autoEvalSuiteId =
    typeof storedOpts.autoEvalSuiteId === "string" &&
    storedOpts.autoEvalSuiteId.trim()
      ? storedOpts.autoEvalSuiteId.trim()
      : null;
  let resolvedOpId =
    params.provisioningOperationId ??
    (typeof storedOpts.provisioningOperationId === "string"
      ? storedOpts.provisioningOperationId
      : undefined);
  const resolveOpId = async () => {
    if (resolvedOpId) return resolvedOpId;
    const found = await db.findProvisioningOperationByCompileJob(job.id);
    resolvedOpId = found?.id;
    return resolvedOpId;
  };
  let finishedOpConnectionId: string | null = null;
  let scenarioStageStarted = false;
  let scenarioStartAt: string | null = null;
  let scenarioCompileDetail: string | null = null;
  try {
    const st = await s.storageManager.initializeKbStorage(kb.id);
    const fs = new okf.FsOkfStorage(st.rootDir);
    const lang = params.language ?? kb.language ?? "en";
    const compileMode: "full" | "incremental" =
      params.mode === "incremental" || params.mode === "update"
        ? "incremental"
        : "full";
    const [initialProvenance, sources, jobs, conceptPaths] = await Promise.all([
      okf.snapshotGeneratedProvenance(fs, "/"),
      db.listDataSources(kb.id),
      db.listCompileJobs(kb.id),
      okf.listWikiConceptPaths(fs, "/"),
    ]);
    const existingPages = conceptPaths.map((p) => p.replace(/^\/+/u, ""));
    const kbInstr = (await fs.exists("/INSTRUCTIONS.md"))
      ? (await fs.read("/INSTRUCTIONS.md")).trim()
      : "";
    const instructions =
      [kbInstr, params.instructions?.trim()].filter(Boolean).join("\n\n") ||
      undefined;

    const managedPages = new Set<string>();
    const protectedVerifiedPages: string[] = [];
    const existingPageTitles: Record<string, string> = {};
    const existingTemplatePaths: Record<string, string> = {};
    const refIds = new Set<string>();
    const addRef = (r: string) => {
      const id = /^doc:\/\/([^/#]+)/u.exec(r)?.[1];
      if (id) refIds.add(decodeURIComponent(id));
    };
    for (const rel of existingPages) {
      const f = okf.parseFrontmatterFields(await fs.read(rel)) ?? {};
      if (typeof f.title === "string" && f.title.trim())
        existingPageTitles[rel] = f.title.trim();
      if (
        okf.readScenario(f) !== undefined ||
        okf.isBusinessDomain({
          type: String(f.type),
          tags: okf.readTags(f.tags, true),
        })
      )
        managedPages.add(rel);
      if (u.hasHumanVerification(u.extractActorEvents(f.verified)))
        protectedVerifiedPages.push(rel);
      const refs = u.extractOkfSources(f.sources);
      for (const src of refs) addRef(src.resource);
      if (
        rel !== "quickstart.md" &&
        rel !== "wiki/quickstart.md" &&
        refs[0] &&
        u.extractSingleActorEvent(f.generated)?.by ===
          "okf-kb/template-fallback"
      )
        existingTemplatePaths[refs[0].resource.replace(/#.*$/u, "")] ??= rel;
    }
    const protSet = params.force
      ? new Set<string>()
      : new Set(protectedVerifiedPages);
    for (const page of managedPages) protSet.add(page);
    const { issues: driftIssues } = existingPages.length
      ? await cs.inspectKbClaims(kb.id, existingPages)
      : { issues: [] };
    const driftPages = Array.from(new Set(driftIssues.map((i) => i.page)));
    const driftSummary = driftIssues.map(
      (i) =>
        `${i.page}: ${i.kind} claim ${i.claimId} (${i.resources.join(", ")})`,
    );
    for (const rec of (await db.listKbPageClaims(kb.id)).values())
      for (const c of rec.claims)
        for (const ev of c.evidence) addRef(ev.resource);

    const lastDone = jobs.find((j) => j.status === "complete");
    const lastAt = lastDone?.finishedAt ?? lastDone?.updatedAt ?? null;
    const changedSourceIds = sources
      .filter(
        (x) =>
          x.status === "ready" &&
          (!lastAt ||
            x.updatedAt > lastAt ||
            Boolean(x.lastSyncedAt && x.lastSyncedAt > lastAt) ||
            !refIds.has(x.id)),
      )
      .map((x) => x.id);
    const extById = new Map<string, string>();
    for (const x of sources) {
      const c =
        typeof x.metadata.externalUri === "string"
          ? x.metadata.externalUri
          : x.uri;
      if (c && okf.isExternalEvidenceUri(c))
        extById.set(x.id, c.replace(/#.*$/u, ""));
    }
    const mapEv = (res: string) => {
      const m = /^doc:\/\/([^/#]+)(#.*)?$/u.exec(res);
      const ext = m ? extById.get(decodeURIComponent(m[1] ?? "")) : undefined;
      return ext ? `${ext}${m![2] ?? ""}` : res;
    };
    const [{ descriptors, readers }, repoExplorer] = await Promise.all([
      buildSourceCatalog(s, kb.id, sources),
      buildRepoExplorer(s, kb.id, sources),
    ]);
    const persistedOpts: Record<string, unknown> = {
      ...storedOpts,
      ...params,
      ...(autoEvalSuiteId ? { autoEvalSuiteId } : {}),
    };
    let resumed: u.CompileCheckpoint | null = null;
    if (params.resumeJobId) {
      const prior = await db.getCompileJob(params.resumeJobId);
      if (!prior)
        throw new Error(
          `Resume compile job "${params.resumeJobId}" not found.`,
        );
      if (prior.kbId !== kb.id)
        throw new Error(
          `Resume compile job "${params.resumeJobId}" does not belong to knowledge base "${kb.id}".`,
        );
      resumed = u.extractCompileCheckpoint(
        await db.getCompileJobOptions(params.resumeJobId),
      );
    }
    let cpPlan: WikiPlan | undefined = resumed?.plan;
    const cpDone = new Set(
      (resumed?.completedPages ?? []).map(u.normalizePagePath),
    );
    const saveCp = () =>
      db.saveCompileJobOptions(job.id, {
        ...persistedOpts,
        checkpoint: u.clean({
          plan: cpPlan,
          completedPages: Array.from(cpDone),
        }),
      });
    if (cpPlan || cpDone.size) await saveCp();

    let planned = cpPlan
      ? cpPlan.pages.map((p) => u.normalizePagePath(p.path))
      : [];
    const donePaths = new Set(cpDone);
    let [inTok, outTok] = [0, 0];

    const ports: WikiCompilerPorts = {
      listSources: async () => descriptors,
      readSource: async (id, range) => {
        const r = readers.get(id);
        if (!r) throw new Error(`Source not found: ${id}`);
        const sl = u.sliceSourceText(await r(), range);
        inTok += u.estimateTokens(sl);
        return sl;
      },
      ...repoExplorer,
      listExistingPages: async () =>
        (await okf.listWikiConceptPaths(fs, "/")).map((p) =>
          p.replace(/^\/+/u, ""),
        ),
      readPage: async (p) => {
        const c = u.normalizePagePath(p);
        return (await fs.exists(c)) ? fs.read(c) : null;
      },
      writePage: async (p, md) => {
        const c = u.normalizePagePath(p);
        if (protSet.has(c)) return;
        const rep = okf.repairOkfFrontmatter(
          md,
          c,
          okf.resolveConceptTypeLabel(lang),
        ).content;
        outTok += u.estimateTokens(rep);
        await fs.write(c, rep);
      },
      lintPage: async (p, md) => {
        const c = u.normalizePagePath(p);
        const ex = new Set(
          (await okf.listWikiConceptPaths(fs, "/")).map((x) =>
            x.replace(/^\/+/u, ""),
          ),
        );
        ex.add(c);
        return okf
          .lintOkfPage(c, md, { existingPages: ex })
          .map(({ code, message }) => ({ code, message }));
      },
      submitPlan: async (plan) => {
        planned = plan.pages.map((p) => u.normalizePagePath(p.path));
        await saveJob({
          status: "generating",
          progress: 15,
          totalPages: planned.length,
          completedPages: 0,
          currentStep: "generating",
          message: `Planned ${planned.length} OKF page(s)`,
        });
        return { accepted: planned.length };
      },
      inspectClaims: async (p) => {
        const c = u.normalizePagePath(p);
        return (await cs.inspectPageClaims(kb.id, c)).claims.map((cl) => ({
          id: cl.id,
          pagePath: c,
          statement: cl.statement,
          status: cl.issue ? cl.issue.kind : "verified",
          evidence: cl.evidence.map((resource) => ({ resource })),
        }));
      },
      submitPage: async (i) => {
        const c = u.normalizePagePath(i.path);
        if (managedPages.has(c))
          throw badRequest("业务域与场景请通过场景修订流程更新：" + c);
        donePaths.add(c);
        const content = (await fs.exists(c)) ? await fs.read(c) : "";
        const byStmt = new Map(
          ((await db.getPageClaims(kb.id, c))?.claims ?? []).map((cl) => [
            cl.statement.trim(),
            cl.id,
          ]),
        );
        const seen = new Set<string>();
        const ops: S.ClaimOperation[] = [];
        const addId = (op: "retract" | "confirm", ids?: readonly string[]) => {
          for (const id of ids ?? [])
            if (!seen.has(id)) {
              seen.add(id);
              ops.push({ op, id });
            }
        };
        addId("retract", i.retractedClaimIds);
        addId("confirm", i.confirmedClaimIds);
        for (const prop of i.claims ?? []) {
          if (!prop.evidence.length) continue;
          const ev = prop.evidence.map((e) => ({
            resource: mapEv(e.resource),
          }));
          const dup =
            byStmt.get(prop.statement.trim()) ??
            (prop.id && Array.from(byStmt.values()).includes(prop.id)
              ? prop.id
              : undefined);
          if (dup && !seen.has(dup)) {
            seen.add(dup);
            ops.push({
              op: "update",
              id: dup,
              statement: prop.statement,
              evidence: ev,
            });
          } else if (!dup)
            ops.push({ op: "add", statement: prop.statement, evidence: ev });
        }
        if (ops.length)
          await reconcileClaims(
            s,
            kb.id,
            c,
            ops,
            okf.hashConceptBody(content),
            "okf-kb/compiler",
          );
        return {
          completed: true,
          remaining: Math.max(0, planned.length - donePaths.size),
        };
      },
    };

    const res = await compileKnowledgeBaseWithAgent(
      u.clean({
        kbName: kb.name,
        kbDescription: kb.description,
        kbMode: kb.mode,
        language: lang,
        ports,
        mode: params.compilerMode ?? "auto",
        compileMode,
        force: params.force,
        targetSourceIds: params.sourceIds,
        changedSourceIds,
        driftPages,
        driftSummary,
        protectedVerifiedPages: [
          ...new Set([...protectedVerifiedPages, ...managedPages]),
        ],
        existingPageTitles,
        existingTemplatePaths,
        maxPages: params.maxPages,
        instructions,
        anthropicApiKey: s.config.anthropicApiKey,
        initialPlan: cpPlan,
        completedPagePaths: cpDone.size ? Array.from(cpDone) : undefined,
        onPlanCreated: async (plan: WikiPlan) => {
          cpPlan = plan;
          await saveCp();
        },
        onPageCompleted: async (o: { status: string; path: string }) => {
          if (o.status === "completed") {
            cpDone.add(u.normalizePagePath(o.path));
            await saveCp();
          }
        },
        onProgress: async (p: {
          phase: S.CompileJob["status"];
          totalPages?: number;
          completedPages?: number;
          currentPage?: string;
          message: string;
        }) => {
          const progress =
            p.phase === "planning"
              ? 10
              : p.phase === "generating" && p.totalPages
                ? Math.min(
                    80,
                    15 +
                      Math.round(((p.completedPages ?? 0) / p.totalPages) * 65),
                  )
                : p.phase === "finalizing"
                  ? 85
                  : p.phase === "complete"
                    ? 90
                    : job.progress;
          await saveJob(
            u.clean({
              status:
                p.phase === "complete" ? ("finalizing" as const) : p.phase,
              progress,
              totalPages: p.totalPages,
              completedPages: p.completedPages,
              currentStep: p.currentPage ?? p.phase,
              message: p.message,
            }),
          );
        },
      }),
    );

    await saveJob({
      status: "finalizing",
      progress: 90,
      currentStep: "finalizing",
      message: "Running OKF finalizer, Git commit, and H2 section indexing",
    });
    const fin = await finalizeKbBundle(s, kb, {
      initialProvenance,
      language: lang,
      producerActor: `okf-kb/${res.mode}`,
      commitMessage: `Compile OKF wiki (${compileMode}, ${res.completedCount} pages, ${res.mode})`,
      logAction: "compile",
      logSummary: `Compiled (${compileMode}, ${res.mode}): ${res.completedCount} page(s) updated`,
    });
    const review = managedPages.size
      ? await s.reviewMonitoredScenarios(kb)
      : "";
    const opId = await resolveOpId();
    const compileDoneAt = new Date().toISOString();
    const compileDetail = `${res.completedCount} page(s), ${fin.sectionCount} section(s)`;
    let scenarioRes: AutoScenarioGenerationResult | null = null;
    let scenDoneAt: string | null = null;
    if (autoGenerateScenarios) {
      scenarioStartAt = compileDoneAt;
      scenarioCompileDetail = compileDetail;
      await saveJob({
        progress: 95,
        currentStep: "generating_scenarios",
        message: "Generating grounded business domain and scenario drafts",
      });
      if (opId) {
        await db.updateProvisioningOperationAtomic(
          kb.workspaceId,
          opId,
          (op) => ({
            ...op,
            compileJobId: op.compileJobId ?? job.id,
            status: "generating_scenarios",
            evaluatedRevisionSha: fin.revisionSha ?? null,
            stages: {
              ...op.stages,
              compile: {
                status: "completed",
                startedAt:
                  op.stages.compile.startedAt ?? job.startedAt ?? compileDoneAt,
                finishedAt: compileDoneAt,
                detail: compileDetail,
                error: null,
              },
              scenarios: {
                status: "running",
                startedAt: compileDoneAt,
                finishedAt: null,
                detail: null,
                error: null,
              },
            },
            updatedAt: compileDoneAt,
          }),
        );
      }
      scenarioStageStarted = true;
      scenarioRes = await autoGenerateScenariosForKb(
        s,
        workspaceSystemPrincipal(kb.workspaceId, "okf-kb/auto-provision"),
        kb,
        fin.revisionSha ?? "HEAD",
      );
      scenDoneAt = new Date().toISOString();
    }
    const finalHeadSha = (await st.getHeadSha())?.trim() ?? "";
    if (finalHeadSha) s.storageManager.setHeadSha(kb.id, finalHeadSha);
    let evalStage: S.ProvisionStage | undefined;
    let evalEvaluationRunId: string | null = null;
    let evalBenchmarkRunId: string | null = null;
    if (autoEvalSuiteId) {
      const scenarioWriteFailures = scenarioRes
        ? Math.max(
            scenarioRes.failedWriteCount,
            scenarioRes.writeFailures.length,
          )
        : 0;
      const scenarioOutcome = scenarioRes
        ? resolveAutoScenarioOutcome(
            scenarioRes,
            scenarioStartAt ?? compileDoneAt,
            scenDoneAt ?? new Date().toISOString(),
          )
        : null;
      const scenarioFailed =
        autoGenerateScenarios &&
        (!scenarioRes ||
          scenarioWriteFailures > 0 ||
          scenarioOutcome?.status === "failed" ||
          scenarioOutcome?.status === "partial");
      const skipReason =
        res.completedCount <= 0
          ? "Skipped auto-eval because no pages were compiled"
          : res.failedCount > 0
            ? `Skipped auto-eval because ${res.failedCount} page(s) failed during compilation`
            : scenarioFailed
              ? "Skipped auto-eval because scenario generation failed or had write failures"
              : autoGenerateScenarios &&
                  scenarioRes?.skippedReason === "no_compiled_pages"
                ? "Skipped auto-eval because scenario generation was skipped (no_compiled_pages)"
                : finalHeadSha === ""
                  ? "Skipped auto-eval because final revision SHA was unavailable"
                  : null;
      if (skipReason) {
        evalStage = {
          status: "skipped",
          startedAt: null,
          finishedAt: new Date().toISOString(),
          detail: skipReason,
          error: null,
        };
      } else {
        const evalStartedAt = new Date().toISOString();
        await saveJob({
          progress: 98,
          currentStep: "evaluating",
          message: "Running post-sync auto-evaluation",
        }).catch(() => undefined);
        if (opId) {
          await db
            .updateProvisioningOperationAtomic(kb.workspaceId, opId, (op) => ({
              ...op,
              compileJobId: op.compileJobId ?? job.id,
              evaluatedRevisionSha: finalHeadSha,
              stages: {
                ...op.stages,
                compile:
                  op.stages.compile.status === "completed"
                    ? op.stages.compile
                    : {
                        status: "completed",
                        startedAt:
                          op.stages.compile.startedAt ??
                          job.startedAt ??
                          compileDoneAt,
                        finishedAt: compileDoneAt,
                        detail: compileDetail,
                        error: null,
                      },
                scenarios: scenarioRes
                  ? resolveAutoScenarioOutcome(
                      scenarioRes,
                      op.stages.scenarios.startedAt ?? compileDoneAt,
                      scenDoneAt ?? evalStartedAt,
                    ).stage
                  : {
                      status: "skipped",
                      startedAt: null,
                      finishedAt: compileDoneAt,
                      detail: "autoGenerateScenarios disabled",
                      error: null,
                    },
                eval: {
                  status: "running",
                  startedAt: evalStartedAt,
                  finishedAt: null,
                  detail: null,
                  error: null,
                },
              },
              updatedAt: evalStartedAt,
            }))
            .catch(() => undefined);
        }
        try {
          const evalRes = await s.runPostSyncAutoEval(kb.id, autoEvalSuiteId, {
            expectedHeadSha: finalHeadSha,
          });
          const evalFinishedAt = new Date().toISOString();
          evalEvaluationRunId = evalRes.evaluationRunId ?? null;
          evalBenchmarkRunId = evalRes.benchmarkRunId ?? null;
          const detail =
            evalRes.status === "failed"
              ? redactUrlSecrets(evalRes.detail)
              : evalRes.detail;
          evalStage = {
            status: evalRes.status,
            startedAt: evalStartedAt,
            finishedAt: evalFinishedAt,
            detail,
            error: evalRes.status === "failed" ? detail : null,
          };
        } catch (evalErr) {
          const evalFinishedAt = new Date().toISOString();
          const evalMsg = redactUrlSecrets(errorMessage(evalErr));
          s._warn("post_sync_auto_eval_failed", {
            kbId: kb.id,
            jobId: job.id,
            suiteId: autoEvalSuiteId,
            error: evalMsg,
          });
          evalStage = {
            status: "failed",
            startedAt: evalStartedAt,
            finishedAt: evalFinishedAt,
            detail: evalMsg,
            error: evalMsg,
          };
        }
      }
    }
    const opDoneAt = evalStage?.finishedAt ?? scenDoneAt ?? compileDoneAt;
    const evaluatedRevisionSha =
      finalHeadSha || scenarioRes?.revisionSha || fin.revisionSha || null;
    const terminalOpMutator:
      | ((op: S.ProvisioningOperation) => S.ProvisioningOperation | null)
      | undefined = opId
      ? (op) => {
          const compileStage: S.ProvisionStage =
            op.stages.compile.status === "completed"
              ? op.stages.compile
              : {
                  status: "completed",
                  startedAt:
                    op.stages.compile.startedAt ??
                    job.startedAt ??
                    compileDoneAt,
                  finishedAt: compileDoneAt,
                  detail: compileDetail,
                  error: null,
                };
          if (scenarioRes) {
            const outcome = resolveAutoScenarioOutcome(
              scenarioRes,
              op.stages.scenarios.startedAt ?? compileDoneAt,
              scenDoneAt ?? opDoneAt,
            );
            return {
              ...op,
              compileJobId: op.compileJobId ?? job.id,
              status: outcome.status,
              evaluatedRevisionSha:
                evaluatedRevisionSha ?? op.evaluatedRevisionSha ?? null,
              evalEvaluationRunId,
              evalBenchmarkRunId,
              generatedDomainCount: scenarioRes.generatedDomainCount,
              generatedScenarioCount: scenarioRes.generatedScenarioCount,
              proposalCount: scenarioRes.proposalCount,
              stages: {
                ...op.stages,
                compile: compileStage,
                scenarios: outcome.stage,
                ...(evalStage ? { eval: evalStage } : {}),
              },
              errorMessage: outcome.errorMessage,
              updatedAt: opDoneAt,
              finishedAt: opDoneAt,
            };
          }
          return {
            ...op,
            compileJobId: op.compileJobId ?? job.id,
            status: "completed",
            evaluatedRevisionSha:
              evaluatedRevisionSha ?? op.evaluatedRevisionSha ?? null,
            evalEvaluationRunId,
            evalBenchmarkRunId,
            stages: {
              ...op.stages,
              compile: compileStage,
              scenarios: {
                status: "skipped",
                startedAt: null,
                finishedAt: compileDoneAt,
                detail: "autoGenerateScenarios disabled",
                error: null,
              },
              ...(evalStage ? { eval: evalStage } : {}),
            },
            errorMessage: null,
            updatedAt: opDoneAt,
            finishedAt: opDoneAt,
          };
        }
      : undefined;
    const warn = fin.lintWarnings.length
      ? ` (${fin.lintWarnings.length} lint warning(s))`
      : "";
    const finishedAt = new Date().toISOString();
    job = {
      ...job,
      status: "complete",
      progress: 100,
      totalPages: res.plan.pages.length,
      completedPages: res.completedCount,
      currentStep: "complete",
      finishedAt,
      updatedAt: finishedAt,
      message: `Compiled ${res.completedCount} page(s) and indexed ${fin.sectionCount} H2 section(s)${warn}${review}`,
    };
    const finalizedOp = await db.completeCompileJobAndProvisioningOp(
      job,
      kb.workspaceId,
      opId,
      terminalOpMutator,
    );
    if (
      finalizedOp &&
      (finalizedOp.status === "completed" ||
        finalizedOp.status === "partial" ||
        finalizedOp.status === "failed")
    ) {
      finishedOpConnectionId = finalizedOp.connectionId;
    }
    await jq
      .publishEvent({
        jobId: job.id,
        kbId: kb.id,
        status: job.status,
        progress: job.progress,
        message: job.message,
      })
      .catch(() => undefined);
    s.metrics?.recordJobOutcome(
      "complete",
      Math.round((performance.now() - jobStart) * 100) / 100,
    );
    const fbChars = sources.reduce(
      (sum, x) =>
        sum +
        (typeof x.metadata.char_count === "number" && x.metadata.char_count > 0
          ? x.metadata.char_count
          : 0),
      0,
    );
    await s.recordUsageBestEffort(
      kb.workspaceId,
      kb.id,
      "compile",
      inTok > 0 ? inTok : Math.ceil(fbChars / 4),
      outTok,
      res.mode,
      { jobId: job.id, compileMode, completedPages: res.completedCount },
    );
  } catch (err) {
    const failMsg = redactUrlSecrets(errorMessage(err));
    const failAt = new Date().toISOString();
    const opId = await resolveOpId().catch(() => undefined);
    job = {
      ...job,
      status: "failed",
      currentStep: "failed",
      error: failMsg,
      message: `Compile failed: ${failMsg}`,
      finishedAt: failAt,
      updatedAt: failAt,
    };
    const failedOpMutator = (op: S.ProvisioningOperation) =>
      scenarioStageStarted
        ? {
            ...op,
            compileJobId: op.compileJobId ?? job.id,
            status: "failed" as const,
            stages: {
              ...op.stages,
              compile:
                op.stages.compile.status === "completed"
                  ? op.stages.compile
                  : {
                      status: "completed" as const,
                      startedAt:
                        op.stages.compile.startedAt ??
                        job.startedAt ??
                        scenarioStartAt ??
                        failAt,
                      finishedAt: scenarioStartAt ?? failAt,
                      detail: scenarioCompileDetail,
                      error: null,
                    },
              scenarios: {
                status: "failed" as const,
                startedAt:
                  op.stages.scenarios.startedAt ?? scenarioStartAt ?? failAt,
                finishedAt: failAt,
                detail: null,
                error: failMsg,
              },
              ...(autoEvalSuiteId || op.stages.eval
                ? {
                    eval: {
                      status: "skipped" as const,
                      startedAt: null,
                      finishedAt: failAt,
                      detail: "Skipped due to scenario generation failure",
                      error: null,
                    },
                  }
                : {}),
            },
            errorMessage: failMsg,
            updatedAt: failAt,
            finishedAt: failAt,
          }
        : {
            ...op,
            compileJobId: op.compileJobId ?? job.id,
            status: "failed" as const,
            stages: {
              ...op.stages,
              compile: {
                status: "failed" as const,
                startedAt:
                  op.stages.compile.startedAt ?? job.startedAt ?? failAt,
                finishedAt: failAt,
                detail: null,
                error: failMsg,
              },
              scenarios: {
                status: "skipped" as const,
                startedAt: null,
                finishedAt: failAt,
                detail: "Skipped due to compile failure",
                error: null,
              },
              ...(autoEvalSuiteId || op.stages.eval
                ? {
                    eval: {
                      status: "skipped" as const,
                      startedAt: null,
                      finishedAt: failAt,
                      detail: "Skipped due to compile failure",
                      error: null,
                    },
                  }
                : {}),
            },
            errorMessage: failMsg,
            updatedAt: failAt,
            finishedAt: failAt,
          };
    const failedOp = await db.completeCompileJobAndProvisioningOp(
      job,
      kb.workspaceId,
      opId,
      opId ? failedOpMutator : undefined,
    );
    if (failedOp) {
      finishedOpConnectionId = failedOp.connectionId;
    }
    await jq
      .publishEvent({
        jobId: job.id,
        kbId: kb.id,
        status: job.status,
        progress: job.progress,
        message: job.message,
      })
      .catch(() => undefined);
    s.metrics?.recordJobOutcome(
      "failed",
      Math.round((performance.now() - jobStart) * 100) / 100,
    );
  } finally {
    if (finishedOpConnectionId) {
      s._notifyProvisioningOpFinished(kb.id, finishedOpConnectionId);
    }
  }
}
