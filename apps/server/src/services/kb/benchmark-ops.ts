import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  type BenchmarkArm,
  type BenchmarkArmResult,
  type BenchmarkCatalogFacts,
  type BenchmarkRetrievalPayload,
  type BenchmarkSupplyPorts,
  type BenchmarkTaskSpec,
  type FirstDivergenceKind,
  type ReadRepoFileInput,
  type ReadRepoFileResult,
  runBenchmarkSuite,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { buildPaginationMeta } from "../../lib/pagination.js";
import { runGit, SubprocessError } from "../../lib/subprocess.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import { readSourceDocumentWithRetry } from "../storage-manager.js";
import * as u from "./text-utils.js";
import type { AuthActor } from "./types.js";

const DEFAULT_BENCHMARK_MAX_TOKENS = 6000;
const GIT_SHA_RE = /^[0-9a-f]{7,64}$/iu;
const INACTIVE_CONTROL_LINE_RE = /^.*\[INACTIVE(?::[^\]]*)?\].*$/gimu;

const norm = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

const stripInactiveControlLines = (text: string) =>
  text.replace(INACTIVE_CONTROL_LINE_RE, "");

const controlAppliesToEnvironment = (
  environments: readonly string[],
  targetEnv?: string,
) => {
  const target = targetEnv?.trim().toLowerCase();
  if (!target || !environments.length) return true;
  return environments.some((e) => {
    const v = e.trim().toLowerCase();
    return v === "*" || v === "all" || v === target;
  });
};

const normRelPagePath = (p: string) =>
  p
    .normalize("NFKC")
    .trim()
    .replace(/\\/gu, "/")
    .replace(/\/+/gu, "/")
    .replace(/\/(?:\.\/)+/gu, "/")
    .replace(/^(?:\.\/|\/)+/gu, "")
    .replace(/\/+$/gu, "")
    .toLowerCase();

const extractPackedPageSection = (
  packedMarkdown: string,
  targetHeader: string,
  kbName: string,
  allPageHeaders: ReadonlySet<string>,
) => {
  const lines = packedMarkdown.split(/\r?\n/u);
  const sectionsStart = lines.findIndex(
    (line) => line.trim() === "## Sections",
  );
  if (sectionsStart < 0) return null;
  let startIdx = -1;
  for (let i = sectionsStart + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (
      trimmed === "## Related Pages (1-hop Neighbors)" ||
      trimmed === "## Provenance & Drift Warnings"
    ) {
      break;
    }
    if (trimmed !== targetHeader) continue;
    const nextLine = lines[i + 1];
    if (
      nextLine?.startsWith("> KB: ") &&
      !nextLine.startsWith(`> KB: ${kbName} | `) &&
      nextLine.trim() !== `> KB: ${kbName}`
    ) {
      continue;
    }
    startIdx = i + 1;
    break;
  }
  if (startIdx < 0) return null;
  if (startIdx < lines.length && lines[startIdx]!.startsWith("> KB: ")) {
    startIdx += 1;
  }
  let endIdx = lines.length;
  for (let i = startIdx; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (
      allPageHeaders.has(trimmed) ||
      trimmed === "## Related Pages (1-hop Neighbors)" ||
      trimmed === "## Provenance & Drift Warnings"
    ) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join("\n").trim();
};

const textKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const normRepo = (value: string) => value.trim().replace(/\/+$/u, "");

const uniqueStrings = (values: Iterable<string | undefined | null>) => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
};

const clampScore = (value: number) =>
  Math.max(0, Math.min(100, Math.round(value)));

const round2 = (value: number) => Math.round(value * 100) / 100;

const round4 = (value: number) => Math.round(value * 10000) / 10000;

const stripRepoResourcePath = (raw: string) => {
  const base = raw.trim().split("#", 1)[0] ?? "";
  const withRef = /^[a-z][a-z0-9+.-]*:\/\/[^#]*?@[^/#]+\/(.+)$/iu.exec(base);
  if (withRef) return withRef[1]!.replace(/^\/+/u, "");
  return base.replace(/^repo:\/\//iu, "").replace(/^\/+/u, "");
};

const extractRepoFromResource = (resource: string): string | undefined => {
  const base = resource.replace(/#.*$/u, "").trim();
  const at = base.indexOf("@");
  if (at > 0 && /^[a-z][a-z0-9+.-]*:\/\//iu.test(base)) {
    return normRepo(base.slice(0, at));
  }
  if (base.startsWith("repo://")) {
    const rest = base.slice(7);
    const slash = rest.indexOf("/");
    if (slash > 0) return rest.slice(0, slash);
  }
  return undefined;
};

const extractGitSourceRepos = (src: S.DataSource): string[] => {
  const repoMeta =
    typeof src.metadata.repository === "string"
      ? normRepo(src.metadata.repository)
      : undefined;
  const uri = src.uri ? normRepo(src.uri) : undefined;
  const name = src.name.trim() || undefined;
  return uniqueStrings([repoMeta, uri, name]);
};

const deriveScenarioRepos = (
  report: S.ScenarioReport,
  gitSourcesById: ReadonlyMap<string, S.DataSource>,
): string[] => {
  const repos = new Set<string>(
    (report.repoBaselines ?? []).map((b) => normRepo(b.repository)),
  );
  const hasBaselines = repos.size > 0;
  for (const ev of report.evidence) {
    if (ev.sourceId) {
      const src = gitSourcesById.get(ev.sourceId);
      if (src) {
        for (const r of extractGitSourceRepos(src)) repos.add(r);
      }
    }
    const base = ev.resource.replace(/#.*$/u, "").trim();
    const at = base.indexOf("@");
    if (at > 0 && /^[a-z][a-z0-9+.-]*:\/\//iu.test(base)) {
      repos.add(normRepo(base.slice(0, at)));
      continue;
    }
    if (!hasBaselines) {
      const inferred = extractRepoFromResource(ev.resource);
      if (inferred) repos.add(inferred);
    }
  }
  for (const binding of report.claimBindings ?? []) {
    const inferred = extractRepoFromResource(binding.resource);
    if (inferred) repos.add(inferred);
  }
  return uniqueStrings(repos);
};

const matchScenarioChains = (
  report: S.ScenarioReport,
  query: string,
  activeFiles: readonly string[] | undefined,
  requestedChain: string | undefined,
  excludedIds: ReadonlySet<string>,
): string[] => {
  const allChains = report.chains ?? [];
  if (requestedChain?.trim()) {
    const wanted = requestedChain.trim().toLowerCase();
    const direct = allChains.find(
      (c) =>
        c.id.toLowerCase() === wanted ||
        c.entry.toLowerCase() === wanted ||
        c.name.toLowerCase() === wanted,
    );
    if (direct) return [direct.id];
  }
  const chains = allChains.filter((c) => !excludedIds.has(c.id));
  if (!chains.length) {
    return uniqueStrings(
      report.steps.map((step) =>
        step.chainId && !excludedIds.has(step.chainId)
          ? step.chainId
          : undefined,
      ),
    );
  }
  const q = textKey(query);
  const fileSet = new Set(activeFiles ?? []);
  const direct = chains.filter((chain) => {
    const fields = [chain.id, chain.name, chain.entry].map(textKey);
    const textHit =
      Boolean(q) &&
      fields.some((f) => Boolean(f) && (q.includes(f) || f.includes(q)));
    const fileHit =
      fileSet.size > 0 &&
      chain.steps.some(
        (step) =>
          fileSet.has(step.page) ||
          (step.symbol ? fileSet.has(step.symbol) : false),
      );
    return textHit || fileHit;
  });
  if (direct.length) return direct.map((c) => c.id);
  const terms = [...new Set(S.tokenizeOkfBm25(query))];
  let best = 0;
  const scored: string[] = [];
  for (const chain of chains) {
    const title = [chain.id, chain.name, chain.entry].map(textKey).join(" ");
    const detail = [
      chain.condition ?? "",
      ...chain.steps.flatMap((step) => [
        step.action,
        step.symbol ?? "",
        step.when ?? "",
      ]),
    ]
      .map(textKey)
      .join(" ");
    const score = S.scenarioTermScore(terms, title, detail);
    if (!score || score < best) continue;
    if (score > best) {
      scored.length = 0;
      best = score;
    }
    scored.push(chain.id);
  }
  return scored.length ? scored : chains.map((c) => c.id);
};

interface ResolvedGitRepo {
  sourceId: string;
  root: string;
  hints: ReadonlySet<string>;
}

const buildRepoHints = (src: S.DataSource, root: string): Set<string> => {
  const hints = new Set<string>();
  const add = (value?: string) => {
    const trimmed = value
      ?.trim()
      .toLowerCase()
      .replace(/\.git$/iu, "");
    if (trimmed) hints.add(trimmed);
  };
  add(src.name);
  add(path.basename(root));
  if (typeof src.metadata.repository === "string") {
    add(src.metadata.repository);
    add(path.posix.basename(src.metadata.repository.replace(/\/+$/u, "")));
  }
  if (src.uri) {
    add(path.posix.basename(src.uri.replace(/\/+$/u, "")));
  }
  return hints;
};

async function buildRepoReader(
  s: KbService,
  kb: S.KnowledgeBase,
  sources: readonly S.DataSource[],
): Promise<(i: ReadRepoFileInput) => Promise<ReadRepoFileResult>> {
  const repos: ResolvedGitRepo[] = [];
  for (const src of sources) {
    if (src.status !== "ready" || src.type !== "git") continue;
    const resolved =
      typeof src.metadata.repoRoot === "string"
        ? null
        : await readSourceDocumentWithRetry(s.db, s.storageManager, kb.id, src);
    const effective = resolved?.source ?? src;
    const rawRoot =
      typeof effective.metadata.repoRoot === "string"
        ? effective.metadata.repoRoot
        : resolved?.document.repoRoot;
    const root = rawRoot ? await realpath(rawRoot).catch(() => null) : null;
    if (!root) continue;
    repos.push({
      sourceId: effective.id,
      root,
      hints: buildRepoHints(effective, root),
    });
  }

  const pickRepos = (sourceId?: string) => {
    if (!sourceId) return repos;
    const target = sourceId.trim();
    const matched = repos.filter(
      (r) => r.sourceId === target || target.startsWith(`${r.sourceId}::`),
    );
    if (!matched.length)
      throw new Error(`Git repository source not found: ${sourceId}`);
    return matched;
  };

  const tryReadInRepo = async (
    repo: ResolvedGitRepo,
    relCandidate: string,
  ): Promise<
    { realPath: string; relPath: string } | { error: Error } | null
  > => {
    const abs = path.resolve(repo.root, relCandidate);
    if (abs !== repo.root && !abs.startsWith(`${repo.root}${path.sep}`)) {
      return { error: new Error(`Path traversal rejected: ${relCandidate}`) };
    }
    const real = await realpath(abs).catch(() => null);
    if (!real) return null;
    if (!real.startsWith(`${repo.root}${path.sep}`)) {
      return {
        error: new Error(`Symlink escapes repository root: ${relCandidate}`),
      };
    }
    const safeRel = u.sanitizeRepoRelativePath(
      path.relative(repo.root, real).replaceAll("\\", "/"),
    );
    if (!safeRel) {
      return {
        error: new Error(`Forbidden repository path rejected: ${relCandidate}`),
      };
    }
    if ((await stat(real).catch(() => null))?.isFile()) {
      return { realPath: real, relPath: safeRel };
    }
    return null;
  };

  const formatLineSlice = (
    sourceId: string,
    relPath: string,
    text: string,
    i: ReadRepoFileInput,
  ): ReadRepoFileResult => {
    const lines = text ? text.split(/\r?\n/u) : [];
    const totalLines = lines.length;
    if (!totalLines) {
      return {
        sourceId,
        path: relPath,
        content: "",
        totalLines: 0,
        startLine: 1,
        endLine: 0,
      };
    }
    const startLine = Math.max(1, Math.floor(i.startLine ?? 1));
    if (startLine > totalLines) {
      return {
        sourceId,
        path: relPath,
        content: "",
        totalLines,
        startLine,
        endLine: totalLines,
      };
    }
    const endLine = Math.min(
      totalLines,
      startLine + 399,
      Math.max(
        startLine,
        i.endLine !== undefined ? Math.floor(i.endLine) : startLine + 199,
      ),
    );
    return {
      sourceId,
      path: relPath,
      content: lines.slice(startLine - 1, endLine).join("\n"),
      totalLines,
      startLine,
      endLine,
    };
  };

  return async (i: ReadRepoFileInput): Promise<ReadRepoFileResult> => {
    const cleanPath = u.assertSafeRepoRelativePath(
      stripRepoResourcePath(i.path),
    );
    const targets = pickRepos(i.sourceId);
    let secErr: Error | null = null;
    for (const repo of targets) {
      const direct = await tryReadInRepo(repo, cleanPath);
      if (direct && "realPath" in direct) {
        const text = await Bun.file(direct.realPath).text();
        return formatLineSlice(repo.sourceId, direct.relPath, text, i);
      }
      if (direct && "error" in direct) secErr = direct.error;
      const slash = cleanPath.indexOf("/");
      if (slash > 0) {
        const head = cleanPath.slice(0, slash).toLowerCase();
        const tail = u.sanitizeRepoRelativePath(cleanPath.slice(slash + 1));
        if (tail && repo.hints.has(head)) {
          const stripped = await tryReadInRepo(repo, tail);
          if (stripped && "realPath" in stripped) {
            const text = await Bun.file(stripped.realPath).text();
            return formatLineSlice(repo.sourceId, stripped.relPath, text, i);
          }
          if (stripped && "error" in stripped) secErr = stripped.error;
        }
      }
    }
    if (!i.sourceId) {
      const kbStorage = s.storageManager.getKbStorage(kb.id);
      if (await kbStorage.exists(cleanPath).catch(() => false)) {
        const text = await kbStorage.read(cleanPath).catch(() => null);
        if (text !== null) {
          return formatLineSlice(`kb:${kb.id}`, cleanPath, text, i);
        }
      }
    }
    throw secErr ?? new Error(`Repository file not found: ${cleanPath}`);
  };
}

interface CatalogSnapshot {
  baseFacts: Omit<BenchmarkCatalogFacts, "factsInCatalog">;
  normCatalogText: string;
}

async function buildCatalogSnapshot(
  s: KbService,
  auth: AuthActor,
  kb: S.KnowledgeBase,
  pages: readonly S.OkfPageSummary[],
  scenarios: readonly S.ScenarioReport[],
  sources: readonly S.DataSource[],
  gitSourcesById: ReadonlyMap<string, S.DataSource>,
): Promise<CatalogSnapshot> {
  const [graph, claimsMap] = await Promise.all([
    s.getGraphForKb(kb),
    s.db.listKbPageClaims(kb.id),
  ]);

  const readyScenarios = scenarios.filter((r) => r.state === "ready");
  const readyScenarioPaths = new Set(readyScenarios.map((r) => r.path));
  const currentPages = pages.filter(
    (p) =>
      S.publicationState(p) === "current" &&
      (p.scenario === undefined || readyScenarioPaths.has(p.path)),
  );
  const currentPagePaths = new Set(currentPages.map((p) => p.path));

  const currentDomains = okf
    .businessDomains(pages)
    .filter((d) => d.state === "current");

  const availableDomains = new Set<string>([
    ...currentDomains.flatMap((d) => [d.path, d.title]),
    ...readyScenarios.flatMap((r) => [r.domainPath, r.domain]),
  ]);
  const availableScenarios = new Set<string>(readyScenarios.map((r) => r.path));
  const availableRepos = new Set<string>([
    ...readyScenarios.flatMap((r) => deriveScenarioRepos(r, gitSourcesById)),
    ...sources
      .filter((src) => src.status === "ready" && src.type === "git")
      .flatMap(extractGitSourceRepos),
  ]);
  const availableChains = new Set<string>(
    readyScenarios.flatMap((r) => [
      ...(r.chains ?? []).map((c) => c.id),
      ...r.steps.flatMap((step) => (step.chainId ? [step.chainId] : [])),
    ]),
  );
  const availablePages = new Set<string>(currentPagePaths);
  const availableControls = new Set<string>(
    readyScenarios.flatMap((r) =>
      (r.controls ?? []).flatMap((c) => [c.key, c.id]),
    ),
  );
  const availableEvidenceResources = new Set<string>([
    ...currentPages.flatMap((p) => p.sources.map((src) => src.resource)),
    ...readyScenarios.flatMap((r) => [
      ...r.evidence.flatMap((e) => [
        e.resource,
        ...e.citations.map((c) => c.resource),
      ]),
      ...(r.claimBindings ?? []).map((cb) => cb.resource),
      ...(r.controls ?? []).flatMap((c) => (c.resource ? [c.resource] : [])),
    ]),
  ]);

  const textParts: string[] = [];

  for (const node of graph.nodes) {
    const pagePath = `${node.id}.md`;
    if (!currentPagePaths.has(pagePath)) continue;
    textParts.push(
      node.title,
      node.description,
      node.aliases.join(" "),
      node.tags.join(" "),
      node.body,
    );
  }

  for (const [rawPagePath, pageClaims] of claimsMap) {
    const pagePath = rawPagePath.replace(/^\/+/u, "");
    if (!currentPagePaths.has(pagePath)) continue;
    for (const claim of pageClaims.claims) {
      textParts.push(claim.statement);
      for (const ev of claim.evidence) {
        availableEvidenceResources.add(ev.resource);
        textParts.push(ev.resource);
      }
    }
  }

  const crossKbRefs = new Map<string, Set<string>>();
  for (const r of readyScenarios) {
    textParts.push(
      r.title,
      r.domain,
      r.domainPath,
      r.owner,
      r.aliases.join(" "),
    );
    for (const chain of r.chains ?? []) {
      textParts.push(
        chain.id,
        chain.name,
        chain.entry,
        chain.condition ?? "",
        ...chain.steps.flatMap((step) => [
          step.action,
          step.page,
          step.symbol ?? "",
          step.when ?? "",
        ]),
        ...(chain.branches ?? []).flatMap((b) => [
          b.condition,
          b.targetChainId,
          b.rationale ?? "",
        ]),
      );
    }
    for (const ctrl of r.controls ?? []) {
      textParts.push(
        ctrl.id,
        ctrl.key,
        ctrl.condition,
        ctrl.environments.join(" "),
        ctrl.defaultValue ?? "",
        ctrl.resource ?? "",
      );
    }
    for (const binding of r.claimBindings ?? []) {
      textParts.push(
        binding.id,
        binding.statement,
        binding.resource,
        binding.environment ?? "",
      );
    }
    for (const baseline of r.repoBaselines ?? []) {
      textParts.push(
        baseline.repository,
        baseline.branch ?? "",
        baseline.commitSha,
        baseline.environment ?? "",
        baseline.configUnit ?? "",
      );
    }
    for (const dep of r.sharedDependencies ?? []) {
      textParts.push(dep.page, dep.title ?? "", dep.role);
      if (dep.kbId && dep.kbId !== kb.id) {
        const set =
          crossKbRefs.get(dep.kbId) ??
          crossKbRefs.set(dep.kbId, new Set()).get(dep.kbId)!;
        set.add(dep.page);
      }
    }
  }

  for (const [refKbId, refPages] of crossKbRefs) {
    const resolved = await s
      .requireKbPermission(auth, refKbId, "kb:read")
      .catch(() => null);
    if (!resolved || resolved.kb.workspaceId !== kb.workspaceId) continue;
    for (const refPage of refPages) {
      const rec = await s
        ._getPageRecord(resolved.kb, refPage)
        .catch(() => null);
      if (!rec || S.publicationState(rec.page) !== "current") continue;
      availablePages.add(rec.page.path);
      for (const src of rec.page.sources) {
        availableEvidenceResources.add(src.resource);
      }
      textParts.push(
        rec.page.title,
        rec.page.description ?? "",
        (rec.page.aliases ?? []).join(" "),
        rec.page.markdown,
      );
    }
  }

  const catalogText = textParts.filter(Boolean).join("\n");
  return {
    baseFacts: {
      availableDomains: uniqueStrings(availableDomains),
      availableScenarios: uniqueStrings(availableScenarios),
      availableRepos: uniqueStrings(availableRepos),
      availableChains: uniqueStrings(availableChains),
      availablePages: uniqueStrings(availablePages),
      availableControls: uniqueStrings(availableControls),
      availableEvidenceResources: uniqueStrings(availableEvidenceResources),
      catalogText,
    },
    normCatalogText: norm(catalogText),
  };
}

async function buildSupplyPorts(
  s: KbService,
  auth: AuthActor,
  kb: S.KnowledgeBase,
  maxTokens: number,
): Promise<BenchmarkSupplyPorts> {
  const [pages, sources] = await Promise.all([
    s.listPagesForKb(kb),
    s.db.listDataSources(kb.id),
  ]);
  const scenarios = await s.scenariosForKb(kb, pages);
  const scenarioPaths = new Set(
    pages.filter((p) => p.scenario !== undefined).map((p) => p.path),
  );
  const gitSourcesById = new Map(
    sources
      .filter((src) => src.status === "ready" && src.type === "git")
      .map((src) => [src.id, src]),
  );

  const [catalog, readRepoFile] = await Promise.all([
    buildCatalogSnapshot(
      s,
      auth,
      kb,
      pages,
      scenarios,
      sources,
      gitSourcesById,
    ),
    buildRepoReader(s, kb, sources),
  ]);

  return {
    retrieveNoKb: async (): Promise<BenchmarkRetrievalPayload> => ({
      content: "",
      tokens: 0,
      truncated: false,
      matchedDomains: [],
      matchedScenarios: [],
      matchedRepos: [],
      matchedChains: [],
      matchedPages: [],
      matchedControls: [],
      evidenceResources: [],
      sharedDependencies: [],
      latencyMs: 0,
    }),

    retrieveRag: async (
      task: BenchmarkTaskSpec,
    ): Promise<BenchmarkRetrievalPayload> => {
      const t0 = performance.now();
      const searchRes = await s.search(auth, {
        kbId: kb.id,
        query: task.query,
        paths: task.activeFiles?.slice(0, S.RETRIEVAL_LIMITS.sourcePathHints),
        limit: 12,
        mode: "bm25",
        expandHops: 0,
        trust: "current",
      });
      const flatHits = searchRes.results
        .filter(
          (hit) =>
            !scenarioPaths.has(hit.page) && !hit.tags?.includes(S.SCENARIO_TAG),
        )
        .slice(0, 6);

      const blocks: string[] = [];
      const matchedPages: string[] = [];
      const evidenceResources: string[] = [];
      let usedTokens = 0;
      let truncated = false;

      for (const hit of flatHits) {
        const body = hit.content.trim();
        if (!body) continue;
        const heading = hit.heading ? ` · ${hit.heading}` : "";
        const header = `### ${hit.title} (${hit.page}${heading})`;
        const block = `${header}\n${body}`;
        const blockTokens = u.estimateTokens(block);
        const remaining = maxTokens - usedTokens;
        if (remaining > 0 && blockTokens <= remaining) {
          blocks.push(block);
          usedTokens += blockTokens;
          if (okf.hasSubstantiveMarkdownBody(body)) {
            matchedPages.push(hit.page);
            for (const src of hit.sources ?? []) evidenceResources.push(src);
          }
        } else {
          truncated = true;
          const headerTokens = u.estimateTokens(header) + 1;
          const bodyRemaining = remaining - headerTokens;
          if (remaining >= 40 && bodyRemaining >= 16) {
            const trimmedBody = u.trimTextToTokenBudget(body, bodyRemaining);
            if (okf.hasSubstantiveMarkdownBody(trimmedBody.content)) {
              blocks.push(`${header}\n${trimmedBody.content}`);
              matchedPages.push(hit.page);
              for (const src of hit.sources ?? []) evidenceResources.push(src);
            }
          }
          break;
        }
      }

      const content = blocks.join("\n\n");
      return {
        content,
        tokens: u.estimateTokens(content),
        truncated,
        matchedDomains: [],
        matchedScenarios: [],
        matchedRepos: [],
        matchedChains: [],
        matchedPages: uniqueStrings(matchedPages),
        matchedControls: [],
        evidenceResources: uniqueStrings(evidenceResources),
        sharedDependencies: [],
        latencyMs: round2(performance.now() - t0),
      };
    },

    retrieveScenarioKb: async (
      task: BenchmarkTaskSpec,
    ): Promise<BenchmarkRetrievalPayload> => {
      const t0 = performance.now();
      let targetScenario = task.scenario?.replace(/^\/+/u, "");
      let indexTokens = 0;
      let indexTruncated = false;

      if (!targetScenario) {
        const indexRes = await s.packContext(auth, {
          kbId: kb.id,
          query: task.query,
          activeFiles: task.activeFiles,
          repository: task.repository,
          scenariosOnly: true,
          maxTokens,
          trust: "current",
        });
        indexTokens = indexRes.budget.usedTokens;
        indexTruncated = indexRes.budget.truncated;
        targetScenario = indexRes.scenarios?.[0]?.path;
      }

      if (!targetScenario) {
        return {
          content: "",
          tokens: indexTokens,
          truncated: indexTruncated,
          matchedDomains: [],
          matchedScenarios: [],
          matchedRepos: [],
          matchedChains: [],
          matchedPages: [],
          matchedControls: [],
          evidenceResources: [],
          sharedDependencies: [],
          latencyMs: round2(performance.now() - t0),
        };
      }

      const packRes = await s.packContext(auth, {
        kbId: kb.id,
        query: task.query,
        activeFiles: task.activeFiles,
        repository: task.repository,
        scenario: targetScenario,
        chain: task.chain,
        environment: task.environment,
        includeShared: true,
        expandDependencies: true,
        maxTokens,
        trust: "current",
      });

      const report = packRes.scenario;
      if (!report) {
        return {
          content: "",
          tokens: indexTokens + packRes.budget.usedTokens,
          truncated: Boolean(indexTruncated || packRes.budget.truncated),
          matchedDomains: [],
          matchedScenarios: [],
          matchedRepos: [],
          matchedChains: [],
          matchedPages: [],
          matchedControls: [],
          evidenceResources: [],
          sharedDependencies: [],
          latencyMs: round2(performance.now() - t0),
        };
      }

      const excludedChainIds = new Set(
        (packRes.excludedChains ?? []).map((c) => c.id),
      );
      const matchedChains = packRes.activeChain
        ? [packRes.activeChain.id]
        : matchScenarioChains(
            report,
            task.query,
            task.activeFiles,
            task.chain,
            excludedChainIds,
          );

      const activeControls = (
        packRes.activeControls ??
        report.controls ??
        []
      ).filter((c) => {
        if ("appliesToEnvironment" in c && c.appliesToEnvironment === false) {
          return false;
        }
        return controlAppliesToEnvironment(c.environments, task.environment);
      });

      const activePackedNorm = norm(
        stripInactiveControlLines(packRes.packedMarkdown),
      );
      const pageHeaders = new Set(
        packRes.matchedPages.map((m) =>
          `### ${m.title} (\`${m.page}\`)`.trim(),
        ),
      );
      const includedPages = packRes.matchedPages.filter((m) => {
        if (m.sections.length === 0) return false;
        const targetHeader = `### ${m.title} (\`${m.page}\`)`.trim();
        const packedSection = extractPackedPageSection(
          packRes.packedMarkdown,
          targetHeader,
          m.kbName,
          pageHeaders,
        );
        return Boolean(
          packedSection && okf.hasSubstantiveMarkdownBody(packedSection),
        );
      });
      const includedPageKeySet = new Set(
        includedPages.map((m) => `${m.kbId}\0${m.page}`),
      );
      const includedCitations = packRes.citations.filter((c) =>
        includedPageKeySet.has(`${c.kbId}\0${c.page}`),
      );
      const tokenInPacked = (token: string) => {
        const nt = norm(token);
        if (!nt) return false;
        return new RegExp(
          `(?:^|[^a-z0-9_./-])${nt.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![a-z0-9_/-])(?!\\.[a-z0-9_])`,
          "u",
        ).test(activePackedNorm);
      };

      const includedShared = packRes.sharedDependencies
        ? packRes.sharedDependencies.filter(
            (d) => d.included && includedPageKeySet.has(`${d.kbId}\0${d.page}`),
          )
        : [];

      const matchedScenarios = uniqueStrings([
        report.path,
        ...includedShared
          .filter((d) => d.kind === "scenario")
          .map((d) => d.page),
      ]);
      const matchedDomains = uniqueStrings([report.domainPath, report.domain]);
      const matchedRepos = deriveScenarioRepos(report, gitSourcesById);
      const matchedPages = uniqueStrings(includedPages.map((p) => p.page));
      const matchedControls = uniqueStrings(
        activeControls.flatMap((c) => {
          const keyHit = tokenInPacked(c.key);
          const idHit = tokenInPacked(c.id);
          if (keyHit) return [c.key, c.id];
          if (idHit) return [c.id];
          return [];
        }),
      );
      const evidenceCandidates = uniqueStrings([
        ...report.evidence.flatMap((e) => [
          e.resource,
          ...e.citations.map((c) => c.resource),
        ]),
        ...(report.claimBindings ?? []).map((cb) => cb.resource),
        ...activeControls.flatMap((c) => (c.resource ? [c.resource] : [])),
        ...includedCitations.flatMap((c) => c.sources ?? []),
      ]);
      const evidenceResources = evidenceCandidates.filter((res) => {
        const nr = norm(res);
        return Boolean(nr && activePackedNorm.includes(nr));
      });
      const sharedDependencies = uniqueStrings(
        includedShared.map((d) => d.page),
      );

      return {
        content: packRes.packedMarkdown,
        tokens: indexTokens + packRes.budget.usedTokens,
        truncated: Boolean(indexTruncated || packRes.budget.truncated),
        matchedDomains,
        matchedScenarios,
        matchedRepos,
        matchedChains,
        matchedPages,
        matchedControls,
        evidenceResources,
        sharedDependencies,
        latencyMs: round2(performance.now() - t0),
        metadata: u.clean({
          activeChain: packRes.activeChain,
          excludedChains: packRes.excludedChains,
          activeControls: packRes.activeControls,
          sharedDependencies: packRes.sharedDependencies,
          warnings: packRes.warnings,
        }),
      };
    },

    inspectCatalog: async (
      task: BenchmarkTaskSpec,
    ): Promise<BenchmarkCatalogFacts> => {
      const factsInCatalog: Record<string, boolean> = {};
      for (const fact of task.requiredFacts ?? []) {
        const needle = norm(fact);
        factsInCatalog[fact] = needle
          ? catalog.normCatalogText.includes(needle)
          : true;
      }
      return {
        ...catalog.baseFacts,
        factsInCatalog,
      };
    },

    readRepoFile,
  };
}

function summarizeArmResults(
  arm: BenchmarkArm,
  tasks: readonly S.BenchmarkTaskResult[],
  parentSummary?: S.BenchmarkArmSummary,
): S.BenchmarkArmSummary {
  const results = tasks
    .map((t) => t.arms.find((a) => a.arm === arm))
    .filter((a): a is BenchmarkArmResult => a !== undefined);
  const totalTasks = results.length;
  const passedTasks = results.filter((r) => r.passed).length;
  const passRate = totalTasks ? round4(passedTasks / totalTasks) : 0;
  const avgDim = (pick: (r: BenchmarkArmResult) => number) =>
    totalTasks
      ? clampScore(results.reduce((sum, r) => sum + pick(r), 0) / totalTasks)
      : 0;
  const divergenceCounts: Record<FirstDivergenceKind, number> = {
    missing_knowledge: 0,
    routing_error: 0,
    verification_gap: 0,
    coding_error: 0,
  };
  for (const r of results) {
    if (r.firstDivergence) {
      divergenceCounts[r.firstDivergence.rootCause] += 1;
    }
  }
  const avgDimensions: S.BenchmarkDimensions = {
    functional: avgDim((r) => r.dimensions.functional),
    implementation: avgDim((r) => r.dimensions.implementation),
    compatibilitySafety: avgDim((r) => r.dimensions.compatibilitySafety),
    engineeringQuality: avgDim((r) => r.dimensions.engineeringQuality),
    overall: avgDim((r) => r.dimensions.overall),
  };
  return u.clean({
    arm,
    totalTasks,
    passedTasks,
    passRate,
    avgDimensions,
    totalTokens: results.reduce((sum, r) => sum + r.tokens, 0),
    avgLatencyMs: totalTasks
      ? round2(results.reduce((sum, r) => sum + r.latencyMs, 0) / totalTasks)
      : 0,
    divergenceCounts,
    overallDelta: parentSummary
      ? round2(avgDimensions.overall - parentSummary.avgDimensions.overall)
      : undefined,
    passRateDelta: parentSummary
      ? round4(passRate - parentSummary.passRate)
      : undefined,
  });
}

function buildComparisonDeltas(armSummaries: readonly S.BenchmarkArmSummary[]) {
  const scenarioSummary = armSummaries.find((a) => a.arm === "scenario-kb");
  const noKbSummary = armSummaries.find((a) => a.arm === "no-kb");
  const ragSummary = armSummaries.find((a) => a.arm === "rag");
  return u.clean({
    scenarioVsNoKbDelta:
      scenarioSummary && noKbSummary
        ? round2(
            scenarioSummary.avgDimensions.overall -
              noKbSummary.avgDimensions.overall,
          )
        : undefined,
    scenarioVsRagDelta:
      scenarioSummary && ragSummary
        ? round2(
            scenarioSummary.avgDimensions.overall -
              ragSummary.avgDimensions.overall,
          )
        : undefined,
  });
}

async function diffChangedPagesSinceRevision(
  s: KbService,
  kb: S.KnowledgeBase,
  parentRevision: string | undefined,
): Promise<Set<string>> {
  const changed = new Set<string>();
  const parentSha = parentRevision?.split(":", 1)[0]?.trim();
  const currentSha = (await s.storageManager.getCachedHeadSha(kb.id))?.trim();
  if (
    !parentSha ||
    !currentSha ||
    parentSha === currentSha ||
    !GIT_SHA_RE.test(parentSha) ||
    !GIT_SHA_RE.test(currentSha)
  ) {
    return changed;
  }
  let stdout: string;
  try {
    ({ stdout } = await runGit(
      [
        "-c",
        "core.quotepath=false",
        "diff",
        "--name-only",
        parentSha,
        currentSha,
      ],
      {
        cwd: s.storageManager.getKbStorage(kb.id).rootDir,
        timeoutMs: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    ));
  } catch (err) {
    if (err instanceof SubprocessError && err.code === "exit") return changed;
    throw err;
  }
  for (const line of stdout.split(/\r?\n/u)) {
    const rel = normRelPagePath(line);
    if (rel.endsWith(".md")) changed.add(rel);
  }
  if (!changed.size) return changed;
  const scenarios = await s.scenariosForKb(kb);
  for (const r of scenarios) {
    const scenarioPath = normRelPagePath(r.path);
    const touched =
      changed.has(scenarioPath) ||
      changed.has(normRelPagePath(r.domainPath)) ||
      r.steps.some((step) => changed.has(normRelPagePath(step.page))) ||
      (r.chains ?? []).some((c) =>
        c.steps.some((step) => changed.has(normRelPagePath(step.page))),
      ) ||
      (r.sharedDependencies ?? []).some(
        (dep) =>
          (!dep.kbId || dep.kbId === kb.id) &&
          changed.has(normRelPagePath(dep.page)),
      );
    if (touched && scenarioPath) changed.add(scenarioPath);
  }
  return changed;
}

const primaryArmsForTask = (
  task: S.BenchmarkTaskResult,
  targetArms: readonly BenchmarkArm[],
): S.BenchmarkArmResult[] => {
  if (targetArms.includes("scenario-kb")) {
    const scenarioArm = task.arms.find((a) => a.arm === "scenario-kb");
    return scenarioArm ? [scenarioArm] : [];
  }
  return targetArms
    .map((arm) => task.arms.find((a) => a.arm === arm))
    .filter((a): a is S.BenchmarkArmResult => a !== undefined);
};

async function selectAffectedTaskIds(
  parent: S.BenchmarkRun,
  arms: readonly BenchmarkArm[],
  input: S.RerunBenchmarkInput,
  s: KbService,
  kb: S.KnowledgeBase,
): Promise<Set<string>> {
  const affected = new Set<string>();
  const hasExplicitFilter = Boolean(
    input.taskIds?.length || input.rootCauses?.length,
  );
  const wantedIds = new Set(input.taskIds ?? []);
  const wantedCauses = new Set(input.rootCauses ?? []);

  for (const pt of parent.tasks) {
    const hasAllArms = arms.every((arm) => pt.arms.some((a) => a.arm === arm));
    if (!hasAllArms) affected.add(pt.taskId);
  }

  if (hasExplicitFilter) {
    for (const pt of parent.tasks) {
      if (wantedIds.has(pt.taskId)) {
        affected.add(pt.taskId);
        continue;
      }
      if (wantedCauses.size) {
        const inspected = primaryArmsForTask(pt, arms);
        if (
          inspected.some(
            (a) =>
              a.firstDivergence !== undefined &&
              wantedCauses.has(a.firstDivergence.rootCause),
          )
        ) {
          affected.add(pt.taskId);
        }
      }
    }
    return affected;
  }

  const distinctRevs = uniqueStrings(
    parent.tasks.map((pt) => pt.evaluatedRevision ?? parent.revision),
  );
  const changedPathsByRev = new Map<string, Set<string>>();
  for (const rev of distinctRevs) {
    changedPathsByRev.set(rev, await diffChangedPagesSinceRevision(s, kb, rev));
  }
  const anyChanged = [...changedPathsByRev.values()].some(
    (set) => set.size > 0,
  );
  if (anyChanged) {
    const graph = await s.getGraphForKb(kb);
    const changedTextByRev = new Map<string, string>();
    for (const [rev, changedPaths] of changedPathsByRev) {
      if (!changedPaths.size) continue;
      changedTextByRev.set(
        rev,
        norm(
          graph.nodes
            .filter((node) =>
              changedPaths.has(normRelPagePath(`${node.id}.md`)),
            )
            .map((node) => `${node.title}\n${node.description}\n${node.body}`)
            .join("\n"),
        ),
      );
    }
    for (const pt of parent.tasks) {
      const taskRev = pt.evaluatedRevision ?? parent.revision;
      if (!taskRev) continue;
      const changedPaths = changedPathsByRev.get(taskRev);
      if (!changedPaths?.size) continue;
      const refs = uniqueStrings([
        pt.task.scenario,
        pt.task.sourceScenarioPath,
        ...(pt.task.expectedScenarios ?? []),
        ...(pt.task.expectedDomains ?? []),
        ...(pt.task.requiredPages ?? []),
      ]);
      if (
        refs.some((ref) => {
          const normalizedRef = normRelPagePath(ref);
          return Boolean(normalizedRef) && changedPaths.has(normalizedRef);
        })
      ) {
        affected.add(pt.taskId);
        continue;
      }
      const changedText = changedTextByRev.get(taskRev) ?? "";
      const hadMissingKnowledge = primaryArmsForTask(pt, arms).some(
        (a) => a.firstDivergence?.rootCause === "missing_knowledge",
      );
      if (
        hadMissingKnowledge &&
        (pt.task.requiredFacts ?? []).some((fact) =>
          changedText.includes(norm(fact)),
        )
      ) {
        affected.add(pt.taskId);
      }
    }
  }

  if (!affected.size) {
    for (const pt of parent.tasks) {
      if (primaryArmsForTask(pt, arms).some((a) => !a.passed)) {
        affected.add(pt.taskId);
      }
    }
  }
  return affected;
}

export interface RunBenchmarkInternalOptions {
  skipSave?: boolean;
  suiteId?: string | null;
}

export async function runBenchmarkImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.RunBenchmarkInput,
  opts?: RunBenchmarkInternalOptions,
): Promise<S.BenchmarkRun> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const r = await s.requireKbPermission(auth, kbId, "page:write");
  const { kb } = r;
  const arms = [...new Set(input.arms)];
  const maxTokens = input.maxTokens ?? DEFAULT_BENCHMARK_MAX_TOKENS;
  const before = await s.readFreshKbRevision(kb.id);
  const revision = before.versionTag;
  const ports = await buildSupplyPorts(s, auth, before.kb, maxTokens);

  const suite = await runBenchmarkSuite({
    datasetVersion: input.datasetVersion,
    sutVersion: input.sutVersion,
    evaluatorVersion: input.evaluatorVersion,
    arms,
    tasks: input.tasks,
    ports,
    executionMode: input.executionMode ?? "auto",
    maxTokens,
    anthropicApiKey: s.config.anthropicApiKey,
  });

  const after = await s.readFreshKbRevision(kb.id);
  if (
    after.versionTag !== before.versionTag ||
    after.headSha !== before.headSha
  ) {
    throw conflict("评测过程中知识库已更新，请重新运行以使用同一版本");
  }
  const evaluatedRevisionSha = after.headSha;

  const tasks: S.BenchmarkTaskResult[] = suite.tasks.map((t) => ({
    taskId: t.taskId,
    title: t.title,
    query: t.query,
    evaluatedRevision: revision,
    task: t.task,
    arms: t.arms,
  }));
  const armSummaries = suite.arms.map((arm) => summarizeArmResults(arm, tasks));
  const deltas = buildComparisonDeltas(armSummaries);
  const name = (
    input.name?.trim() ||
    `Benchmark ${input.datasetVersion} (${input.sutVersion})`
  ).slice(0, 200);

  const run = S.BenchmarkRunSchema.parse(
    u.clean({
      id: u.makeId("bench"),
      kbId: kb.id,
      name,
      datasetVersion: suite.datasetVersion,
      sutVersion: suite.sutVersion,
      evaluatorVersion: suite.evaluatorVersion,
      parentRunId: null,
      suiteId: opts?.suiteId ?? null,
      suiteBacked: Boolean(opts?.suiteId) || undefined,
      evaluatedRevisionSha,
      revision,
      createdAt: new Date().toISOString(),
      totalTasks: tasks.length,
      latencyMs: suite.latencyMs,
      maxTokens,
      executionMode: suite.executionMode,
      arms: suite.arms,
      armSummaries,
      tasks,
      ...deltas,
    }),
  );

  if (input.save !== false && !opts?.skipSave) {
    await s.db.saveBenchmarkRun(run);
    await s._audit(
      auth,
      kb.workspaceId,
      "benchmark.run",
      "benchmark_run",
      run.id,
      {
        kbId: kb.id,
        datasetVersion: run.datasetVersion,
        sutVersion: run.sutVersion,
        evaluatorVersion: run.evaluatorVersion,
        totalTasks: run.totalTasks,
        arms: run.arms,
        executionMode: run.executionMode,
      },
      r,
    );
  }
  return run;
}

export async function rerunBenchmarkImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.RerunBenchmarkInput,
): Promise<S.BenchmarkRun> {
  const t0 = performance.now();
  await s.requireKbPermission(auth, kbId, "kb:read");
  const r = await s.requireKbPermission(auth, kbId, "page:write");
  const { kb } = r;
  const parent = await s.db.getBenchmarkRun(kb.id, input.parentRunId);
  if (!parent) {
    throw notFound(
      `Benchmark run "${input.parentRunId}" not found in knowledge base "${kb.id}".`,
    );
  }

  if (input.taskIds?.length) {
    const parentTaskIds = new Set(parent.tasks.map((pt) => pt.taskId));
    const unknown = uniqueStrings(
      input.taskIds.filter((id) => !parentTaskIds.has(id)),
    );
    if (unknown.length > 0) {
      throw badRequest(
        `Unknown taskId(s) in parent benchmark run: ${unknown.join(", ")}`,
      );
    }
  }

  const arms = input.arms?.length ? [...new Set(input.arms)] : [...parent.arms];
  const datasetVersion = parent.datasetVersion;
  const sutVersion = input.sutVersion ?? parent.sutVersion;
  const evaluatorVersion = input.evaluatorVersion ?? parent.evaluatorVersion;
  const maxTokens = parent.maxTokens ?? DEFAULT_BENCHMARK_MAX_TOKENS;
  const before = await s.readFreshKbRevision(kb.id);
  const revision = before.versionTag;
  const affectedIds = await selectAffectedTaskIds(
    parent,
    arms,
    input,
    s,
    before.kb,
  );
  const tasksToRun = parent.tasks
    .filter((pt) => affectedIds.has(pt.taskId))
    .map((pt) => pt.task);

  if (tasksToRun.length === 0) {
    throw badRequest(
      "No affected tasks found to rerun in parent benchmark run.",
    );
  }

  const rerunMap = new Map<string, S.BenchmarkTaskResult>();
  const ports = await buildSupplyPorts(s, auth, before.kb, maxTokens);
  const suite = await runBenchmarkSuite({
    datasetVersion,
    sutVersion,
    evaluatorVersion,
    arms,
    tasks: tasksToRun,
    ports,
    executionMode:
      parent.executionMode === "deterministic-sim"
        ? "deterministic-sim"
        : "auto",
    maxTokens,
    anthropicApiKey: s.config.anthropicApiKey,
  });
  const executionMode: S.BenchmarkResolvedExecutionMode = suite.executionMode;
  for (const outcome of suite.tasks) {
    rerunMap.set(outcome.taskId, {
      taskId: outcome.taskId,
      title: outcome.title,
      query: outcome.query,
      task: outcome.task,
      reusedFromParent: false,
      evaluatedRevision: revision,
      arms: outcome.arms,
    });
  }

  const after = await s.readFreshKbRevision(kb.id);
  if (
    after.versionTag !== before.versionTag ||
    after.headSha !== before.headSha
  ) {
    throw conflict("评测过程中知识库已更新，请重新运行以使用同一版本");
  }
  const evaluatedRevisionSha = after.headSha;

  const mergedTasks: S.BenchmarkTaskResult[] = parent.tasks.map((pt) => {
    const fresh = rerunMap.get(pt.taskId);
    if (fresh) return fresh;
    return u.clean({
      taskId: pt.taskId,
      title: pt.title,
      query: pt.query,
      task: pt.task,
      reusedFromParent: true,
      evaluatedRevision: pt.evaluatedRevision ?? parent.revision,
      arms: arms
        .map((arm) => pt.arms.find((a) => a.arm === arm))
        .filter((a): a is S.BenchmarkArmResult => a !== undefined),
    });
  });

  const parentSummaryByArm = new Map(
    parent.armSummaries.map((summary) => [summary.arm, summary]),
  );
  const armSummaries = arms.map((arm) =>
    summarizeArmResults(arm, mergedTasks, parentSummaryByArm.get(arm)),
  );
  const deltas = buildComparisonDeltas(armSummaries);
  const name = (input.name?.trim() || `${parent.name} (rerun)`).slice(0, 200);

  const run = S.BenchmarkRunSchema.parse(
    u.clean({
      id: u.makeId("bench"),
      kbId: kb.id,
      name,
      datasetVersion,
      sutVersion,
      evaluatorVersion,
      parentRunId: parent.id,
      suiteId: parent.suiteId ?? null,
      suiteBacked: Boolean(parent.suiteBacked || parent.suiteId) || undefined,
      evaluatedRevisionSha,
      revision,
      createdAt: new Date().toISOString(),
      totalTasks: mergedTasks.length,
      rerunTaskCount: tasksToRun.length,
      latencyMs: round2(performance.now() - t0),
      maxTokens,
      executionMode,
      arms,
      armSummaries,
      tasks: mergedTasks,
      ...deltas,
    }),
  );

  if (input.save !== false) {
    await s.db.saveBenchmarkRun(run);
    await s._audit(
      auth,
      kb.workspaceId,
      "benchmark.rerun",
      "benchmark_run",
      run.id,
      {
        kbId: kb.id,
        parentRunId: parent.id,
        datasetVersion: run.datasetVersion,
        sutVersion: run.sutVersion,
        evaluatorVersion: run.evaluatorVersion,
        totalTasks: run.totalTasks,
        rerunTaskCount: run.rerunTaskCount,
        arms: run.arms,
      },
      r,
    );
  }
  return run;
}

export async function listBenchmarksImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  opts?: { limit?: number; offset?: number; page?: number; pageSize?: number },
): Promise<S.BenchmarkHistory> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const pageSize = Math.max(
    1,
    Math.min(200, Math.trunc(opts?.limit ?? opts?.pageSize ?? 20)),
  );
  const offset =
    opts?.offset !== undefined
      ? Math.max(0, Math.trunc(opts.offset))
      : opts?.page !== undefined
        ? Math.max(0, (Math.max(1, Math.trunc(opts.page)) - 1) * pageSize)
        : 0;
  const { items, total } = await s.db.listBenchmarkRuns(kbId, pageSize, offset);
  return S.BenchmarkHistorySchema.parse({
    items,
    pagination: buildPaginationMeta(total, offset, pageSize),
  });
}

export async function getBenchmarkImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  runId: string,
): Promise<S.BenchmarkRun> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const run = await s.db.getBenchmarkRun(kbId, runId);
  if (!run) {
    throw notFound(
      `Benchmark run "${runId}" not found in knowledge base "${kbId}".`,
    );
  }
  if (run.suiteId || run.suiteBacked) {
    await s.requireKbPermission(auth, kbId, "page:write");
  }
  return S.BenchmarkRunSchema.parse(run);
}
