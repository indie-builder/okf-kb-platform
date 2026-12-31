import { stat } from "node:fs/promises";
import path from "node:path";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { forbidden } from "../errors.js";
import type { KbService } from "../kb-service.js";
import { readSourceDocumentWithRetry } from "../storage-manager.js";
import * as d from "./diff-utils.js";
import * as u from "./text-utils.js";
import type { AuthActor } from "./types.js";

const MAX_GRAPH_REPO_FILES = 200;

async function isBinaryFile(absPath: string) {
  const buf = await Bun.file(absPath)
    .slice(0, 1024)
    .arrayBuffer()
    .catch(() => null);
  return buf === null || new Uint8Array(buf).includes(0);
}

function parseInlinedGitMarkdown(
  source: S.DataSource,
  markdown: string,
  repository: string,
  branch?: string,
  commitSha?: string,
): okf.ScenarioRepoFile[] {
  const out: okf.ScenarioRepoFile[] = [];
  const re =
    /^## ([^\n]+)\n\nSource: `repo:\/\/([^`\n]+)`\n\n(?:```[^\n]*\n([\s\S]*?)\n```|([\s\S]*?))(?=\n## |$)/gmu;
  for (const match of markdown.matchAll(re)) {
    const filePath = (match[2] ?? match[1] ?? "").trim();
    const text = (match[3] ?? match[4] ?? "").trim();
    if (!filePath || !text) continue;
    out.push({
      sourceId: source.id,
      repository,
      path: filePath,
      text,
      ...(branch ? { branch } : {}),
      ...(commitSha ? { commitSha } : {}),
    });
  }
  return out;
}

async function loadKbRepoFiles(
  s: KbService,
  kbId: string,
  preloadedSources?: readonly S.DataSource[],
): Promise<okf.ScenarioRepoFile[]> {
  const sources = preloadedSources ?? (await s.db.listDataSources(kbId));
  const gitSources = sources.filter(
    (src) =>
      src.status === "ready" &&
      (src.type === "git" ||
        (typeof src.metadata.repoRoot === "string" &&
          src.metadata.repoRoot.trim().length > 0)),
  );
  if (!gitSources.length) return [];

  const groups = await Promise.all(
    gitSources.map(async (source): Promise<okf.ScenarioRepoFile[]> => {
      const extractGitFields = (src: S.DataSource) => {
        const repository =
          (typeof src.metadata.externalUri === "string" &&
          src.metadata.externalUri.trim()
            ? src.metadata.externalUri.trim()
            : src.uri?.trim()) || src.name;
        const branch =
          typeof src.metadata.branch === "string" && src.metadata.branch.trim()
            ? src.metadata.branch.trim()
            : undefined;
        const rawRev = src.metadata.commitSha ?? src.metadata.sourceVersion;
        const commitSha =
          typeof rawRev === "string" && rawRev.trim()
            ? rawRev.trim()
            : undefined;
        return { repository, branch, commitSha };
      };
      const repoRoot =
        typeof source.metadata.repoRoot === "string" &&
        source.metadata.repoRoot.trim()
          ? source.metadata.repoRoot.trim()
          : undefined;

      if (repoRoot) {
        const info = await stat(repoRoot).catch(() => null);
        if (info?.isDirectory()) {
          const { repository, branch, commitSha } = extractGitFields(source);
          const entries = await u.walkRepoFilesSafe(
            repoRoot,
            MAX_GRAPH_REPO_FILES,
          );
          const loaded = await Promise.all(
            entries.map(async (entry): Promise<okf.ScenarioRepoFile | null> => {
              const abs = path.join(repoRoot, entry.path);
              if (await isBinaryFile(abs)) return null;
              const text = await Bun.file(abs)
                .text()
                .catch(() => null);
              if (text === null) return null;
              return {
                sourceId: source.id,
                repository,
                path: entry.path,
                text,
                ...(branch ? { branch } : {}),
                ...(commitSha ? { commitSha } : {}),
              };
            }),
          );
          return loaded.filter(
            (item): item is okf.ScenarioRepoFile => item !== null,
          );
        }
      }

      const resolved = await readSourceDocumentWithRetry(
        s.db,
        s.storageManager,
        kbId,
        source,
      );
      if (!resolved?.document.markdown) return [];
      const { repository, branch, commitSha } = extractGitFields(
        resolved.source,
      );
      return parseInlinedGitMarkdown(
        resolved.source,
        resolved.document.markdown,
        repository,
        branch,
        commitSha,
      );
    }),
  );

  return groups.flat();
}

function buildCompilationArtifacts(
  scenarios: readonly S.ScenarioReport[],
  repoFiles: readonly okf.ScenarioRepoFile[],
): okf.BusinessGraphCompilationHint[] {
  if (!repoFiles.length) return [];
  const extracted = okf.extractRepoSignals(repoFiles);
  const hints: okf.BusinessGraphCompilationHint[] = [];

  const baselinesByRepo = new Map<string, S.ScenarioRepoBaseline>();
  for (const file of repoFiles) {
    if (!file.commitSha || baselinesByRepo.has(file.repository)) continue;
    baselinesByRepo.set(file.repository, {
      repository: file.repository,
      sourceId: file.sourceId,
      ...(file.branch ? { branch: file.branch } : {}),
      commitSha: file.commitSha,
    });
  }

  const repoByResource = new Map<string, string>();
  const signalsByRepo = new Map<string, typeof extracted.perFile>();
  for (const sig of extracted.perFile) {
    const repo = sig.file?.repository;
    if (!repo) continue;
    repoByResource.set(sig.resource, repo);
    const list = signalsByRepo.get(repo) ?? [];
    list.push(sig);
    signalsByRepo.set(repo, list);
  }

  for (const [repository, sigs] of signalsByRepo) {
    const callChains = sigs.flatMap((sig) => sig.callChains);
    const reverseCallers = extracted.reverseCallers.filter(
      (rc) => !rc.resource || repoByResource.get(rc.resource) === repository,
    );
    const mqConsumers = sigs.flatMap((sig) => sig.mqConsumers);
    const registrations = sigs.flatMap((sig) => sig.registrations);
    const compensations = sigs.flatMap((sig) => sig.compensations);
    const detectedControls = sigs.flatMap((sig) => sig.detectedControls);
    const baseline = baselinesByRepo.get(repository);
    if (
      !callChains.length &&
      !reverseCallers.length &&
      !mqConsumers.length &&
      !registrations.length &&
      !compensations.length &&
      !detectedControls.length &&
      !baseline
    )
      continue;
    hints.push({
      repository,
      ...(baseline ? { repoBaselines: [baseline] } : {}),
      callChains,
      reverseCallers,
      mqConsumers,
      registrations,
      compensations,
      detectedControls,
    });
  }

  for (const report of scenarios) {
    const resources = [
      ...report.evidence.map((e) => e.resource),
      ...(report.claimBindings ?? []).map((b) => b.resource),
      ...(report.controls ?? []).flatMap((c) =>
        c.resource ? [c.resource] : [],
      ),
    ];
    if (!resources.length) continue;

    const matchedSignals = extracted.perFile.filter((sig) => {
      const file = sig.file;
      if (!file) return false;
      const sigKey = okf.sourceKey(sig.resource).toLowerCase();
      const sigPath = file.path.replace(/^\/+/u, "").toLowerCase();
      return resources.some((res) => {
        const resKey = okf.sourceKey(res).toLowerCase();
        if (resKey === sigKey) return true;
        if (
          /^[a-z][a-z0-9+.-]*:\/\/[^@]+@/iu.test(resKey) &&
          !okf.matchesRepository(res, file.repository)
        )
          return false;
        const targetPath = d.extractPathFromResource(res);
        return d.pathsMatch(sigPath, targetPath);
      });
    });

    if (!matchedSignals.length) continue;
    const matchedByRepo = new Map<string, typeof matchedSignals>();
    for (const sig of matchedSignals) {
      const repo = sig.file?.repository ?? "";
      const list = matchedByRepo.get(repo) ?? [];
      list.push(sig);
      matchedByRepo.set(repo, list);
    }
    for (const [repository, sigs] of matchedByRepo) {
      const callChains = sigs.flatMap((sig) => sig.callChains);
      const mqConsumers = sigs.flatMap((sig) => sig.mqConsumers);
      const registrations = sigs.flatMap((sig) => sig.registrations);
      const compensations = sigs.flatMap((sig) => sig.compensations);
      const detectedControls = sigs.flatMap((sig) => sig.detectedControls);
      if (
        !callChains.length &&
        !mqConsumers.length &&
        !registrations.length &&
        !compensations.length &&
        !detectedControls.length
      )
        continue;
      hints.push({
        scenarioPath: report.path,
        ...(repository ? { repository } : {}),
        callChains,
        mqConsumers,
        registrations,
        compensations,
        detectedControls,
      });
    }
  }

  return hints;
}

function buildSourceResourceLookup(sources: readonly S.DataSource[]) {
  const snapshots = okf.snapshotSources(sources);
  const byKey = new Map<string, string[]>();
  const add = (key: string, values: readonly string[]) => {
    const cleanKey = okf.sourceKey(key).trim().toLowerCase();
    if (!cleanKey || !values.length) return;
    const merged = new Set(byKey.get(cleanKey) ?? []);
    for (const val of values) {
      const clean = val.trim();
      if (clean) merged.add(clean);
    }
    if (merged.size) byKey.set(cleanKey, [...merged]);
  };

  for (const src of sources) {
    const targets = new Set<string>();
    const extUri =
      typeof src.metadata.externalUri === "string" &&
      src.metadata.externalUri.trim()
        ? src.metadata.externalUri.trim()
        : undefined;
    if (extUri) targets.add(extUri);
    const rawUri = src.uri?.trim();
    if (
      rawUri &&
      (src.type !== "git" ||
        rawUri.startsWith("repo://") ||
        /^[a-z][a-z0-9+.-]*:\/\/[^@]+@[^/]+\/.+/iu.test(rawUri))
    ) {
      targets.add(rawUri);
    }
    const metaPath =
      typeof src.metadata.path === "string" && src.metadata.path.trim()
        ? src.metadata.path.trim()
        : undefined;
    if (metaPath) targets.add(metaPath);

    const list = [...targets];
    if (!list.length) continue;
    add(`doc://${src.id}`, list);
    add(`doc://${encodeURIComponent(src.id)}`, list);
    if (rawUri) add(rawUri, list);
    if (extUri) add(extUri, list);
  }

  return (resource: string): readonly string[] | undefined => {
    const hashIdx = resource.indexOf("#");
    const suffix = hashIdx >= 0 ? resource.slice(hashIdx) : "";
    const key = okf.sourceKey(resource).trim();
    if (!key) return undefined;
    const keyLower = key.toLowerCase();
    const out = new Set<string>();

    const canonical = okf.canonicalEvidence(resource, snapshots);
    if (canonical && canonical !== resource) out.add(canonical);

    for (const resolved of byKey.get(keyLower) ?? []) {
      if (okf.sourceKey(resolved).trim().toLowerCase() === keyLower) continue;
      out.add(
        suffix && !resolved.includes("#") && resolved.includes("://")
          ? `${resolved}${suffix}`
          : resolved,
      );
    }

    return out.size ? [...out] : undefined;
  };
}

async function loadScopedBusinessGraph(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  scope: { includeWorkspace?: boolean; kbIds?: string[] },
) {
  const { kb: primaryKb } = await s.requireKbPermission(auth, kbId, "kb:read");
  let graphKbs: S.KnowledgeBase[];

  if (scope.kbIds?.length) {
    const requestedIds = [
      ...new Set(scope.kbIds.map((id) => id.trim()).filter(Boolean)),
    ];
    const resolved: S.KnowledgeBase[] = [];
    for (const id of requestedIds) {
      const { kb } = await s.requireKbPermission(auth, id, "kb:read");
      if (kb.workspaceId !== primaryKb.workspaceId) {
        throw forbidden(
          `Knowledge base "${id}" does not belong to workspace "${primaryKb.workspaceId}".`,
        );
      }
      resolved.push(kb);
    }
    graphKbs = resolved;
  } else if (scope.includeWorkspace) {
    const wsKbs = await s.listKnowledgeBases(auth, primaryKb.workspaceId);
    const byId = new Map(wsKbs.map((kb) => [kb.id, kb]));
    byId.set(primaryKb.id, primaryKb);
    graphKbs = [...byId.values()];
  } else {
    graphKbs = [primaryKb];
  }

  const pagesByKb = new Map<string, S.OkfPageSummary[]>();
  const pageMapByKb = new Map<string, Map<string, S.OkfPageSummary>>();
  const sourcesByKb = new Map<string, S.DataSource[]>();
  const sourceLookupByKb = new Map<
    string,
    (resource: string) => readonly string[] | undefined
  >();

  await Promise.all(
    graphKbs.map(async (kb) => {
      const [pages, sources] = await Promise.all([
        s.listPagesForKb(kb),
        s.db.listDataSources(kb.id),
      ]);
      pagesByKb.set(kb.id, pages);
      pageMapByKb.set(kb.id, new Map(pages.map((p) => [p.path, p])));
      sourcesByKb.set(kb.id, sources);
      sourceLookupByKb.set(kb.id, buildSourceResourceLookup(sources));
    }),
  );

  const extraCrossKbIds = new Set<string>();
  for (const pages of pagesByKb.values()) {
    for (const page of pages) {
      if (!page.scenario) continue;
      for (const step of [
        ...page.scenario.steps,
        ...(page.scenario.chains ?? []).flatMap((c) => c.steps),
      ]) {
        if (step.refKbId && !pagesByKb.has(step.refKbId))
          extraCrossKbIds.add(step.refKbId);
      }
      for (const dep of page.scenario.sharedDependencies ?? []) {
        if (dep.kbId && !pagesByKb.has(dep.kbId)) extraCrossKbIds.add(dep.kbId);
      }
    }
  }

  if (extraCrossKbIds.size) {
    await Promise.all(
      [...extraCrossKbIds].map(async (targetId) => {
        const perm = await s
          .requireKbPermission(auth, targetId, "kb:read")
          .catch(() => null);
        if (!perm || perm.kb.workspaceId !== primaryKb.workspaceId) return;
        const [pages, sources] = await Promise.all([
          s.listPagesForKb(perm.kb),
          s.db.listDataSources(perm.kb.id),
        ]);
        pageMapByKb.set(perm.kb.id, new Map(pages.map((p) => [p.path, p])));
        sourceLookupByKb.set(perm.kb.id, buildSourceResourceLookup(sources));
      }),
    );
  }

  const crossKbLookup: okf.CrossKbPageLookup = (targetKbId, targetPath) =>
    pageMapByKb.get(targetKbId)?.get(targetPath);
  const crossKbSourceLookup: okf.CrossKbSourceLookup = (targetKbId, resource) =>
    sourceLookupByKb.get(targetKbId)?.(resource);

  const kbInputs = await Promise.all(
    graphKbs.map(async (kb): Promise<okf.BusinessGraphKbInput> => {
      const pages = pagesByKb.get(kb.id) ?? [];
      const refs = pages.flatMap((page) =>
        page.scenario
          ? [
              page.path,
              page.scenario.domain,
              ...page.scenario.steps
                .filter((st) => !st.refKbId || st.refKbId === kb.id)
                .map((st) => st.page),
              ...(page.scenario.chains ?? []).flatMap((c) =>
                c.steps
                  .filter((st) => !st.refKbId || st.refKbId === kb.id)
                  .map((st) => st.page),
              ),
              ...(page.scenario.sharedDependencies ?? [])
                .filter((dep) => !dep.kbId || dep.kbId === kb.id)
                .map((dep) => dep.page),
            ]
          : [],
      );
      const [scenarios, repoFiles] = await Promise.all([
        refs.length
          ? Promise.all([
              s.claimsService
                .inspectKbClaims(kb.id, [...new Set(refs)])
                .then(({ issues }) => new Set(issues.map((i) => i.page))),
              s.sourceSnapshots(kb),
            ]).then(([outdated, snapshots]) =>
              okf.inspectScenarios(
                kb.id,
                pages,
                outdated,
                snapshots,
                crossKbLookup,
              ),
            )
          : Promise.resolve<S.ScenarioReport[]>([]),
        loadKbRepoFiles(s, kb.id, sourcesByKb.get(kb.id)),
      ]);
      const compilationArtifacts = buildCompilationArtifacts(
        scenarios,
        repoFiles,
      );
      return {
        kbId: kb.id,
        kbName: kb.name,
        pages,
        scenarios,
        ...(compilationArtifacts.length ? { compilationArtifacts } : {}),
      };
    }),
  );

  return okf.buildBusinessGraph(kbInputs, {
    crossKbLookup,
    crossKbSourceLookup,
  });
}

export async function getBusinessGraphImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  query: S.BusinessGraphQuery = {},
): Promise<S.BusinessGraphResponse> {
  const graph = await loadScopedBusinessGraph(s, auth, kbId, query);
  return okf.expandBusinessGraph(graph, query);
}

export async function analyzeImpactImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  query: S.ImpactAnalysisQuery,
): Promise<S.ImpactAnalysisResponse> {
  const graph = await loadScopedBusinessGraph(s, auth, kbId, query);
  return okf.analyzeBusinessImpact(graph, query);
}
