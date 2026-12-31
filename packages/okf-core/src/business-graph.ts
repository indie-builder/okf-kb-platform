import {
  DOMAIN_TAG,
  SHARED_CAPABILITY_TAG,
  publicationState,
  type BusinessEdgeType,
  type BusinessGraphEdge,
  type BusinessGraphNode,
  type BusinessGraphQuery,
  type BusinessGraphResponse,
  type BusinessNodeKind,
  type GraphDirection,
  type ImpactAnalysisQuery,
  type ImpactAnalysisResponse,
  type ImpactTargetKind,
  type ImpactTraversalPath,
  type ImpactTraversalStep,
  type ImpactedConsumer,
  type ImpactedDomain,
  type ImpactedRepo,
  type ImpactedScenario,
  type ImpactedSharedCapability,
  type OkfPageSummary,
  type ScenarioCallChain,
  type ScenarioCompensation,
  type ScenarioMqConsumer,
  type ScenarioRegistration,
  type ScenarioRepoBaseline,
  type ScenarioReport,
  type ScenarioReverseCaller,
  type ScenarioRuntimeControl,
  type ScenarioStep,
  type StepRefKind,
} from "@okf-kb/shared";
import type { CrossKbPageLookup } from "./scenarios.js";

export type BusinessGraphPageInput = {
  path: string;
  title: string;
  type: string;
  tags: readonly string[];
  aliases?: readonly string[];
  description?: string;
  domainOwner?: string;
  status?: string;
  isStale?: boolean;
  staleAfterMs?: number;
  supersededBy?: string;
  versionHash?: string;
  sources?: ReadonlyArray<{ resource: string; label?: string }>;
  scenario?: OkfPageSummary["scenario"];
};

export type BusinessGraphCompilationHint = {
  scenarioPath?: string;
  chainId?: string;
  repository?: string;
  repoBaselines?: readonly ScenarioRepoBaseline[];
  callChains?: readonly ScenarioCallChain[];
  reverseCallers?: readonly ScenarioReverseCaller[];
  mqConsumers?: readonly ScenarioMqConsumer[];
  registrations?: readonly ScenarioRegistration[];
  compensations?: readonly ScenarioCompensation[];
  detectedControls?: readonly ScenarioRuntimeControl[];
};

export type BusinessGraphKbInput = {
  kbId: string;
  kbName: string;
  pages: readonly BusinessGraphPageInput[];
  scenarios: readonly ScenarioReport[];
  compilationArtifacts?: readonly BusinessGraphCompilationHint[];
};

export type CrossKbSourceLookup = (
  kbId: string,
  resource: string,
) => ReadonlyArray<string> | string | undefined;

export type BusinessGraphBuildOptions = {
  crossKbLookup?: CrossKbPageLookup;
  crossKbSourceLookup?: CrossKbSourceLookup;
};

export type BusinessGraph = {
  kbIds: string[];
  nodes: BusinessGraphNode[];
  edges: BusinessGraphEdge[];
  nodesById: ReadonlyMap<string, BusinessGraphNode>;
  outgoing: ReadonlyMap<string, readonly BusinessGraphEdge[]>;
  incoming: ReadonlyMap<string, readonly BusinessGraphEdge[]>;
};

type ParsedResource = {
  resource: string;
  repository?: string;
  filePath?: string;
  fullPath?: string;
};

type ResolvedTarget = {
  nodeId: string;
  matchedViaSource: boolean;
  matchedChains?: string[];
};

const DEFAULT_LAYER_BY_KIND: Record<BusinessNodeKind, number> = {
  domain: 0,
  scenario: 1,
  shared_capability: 2,
  page: 2,
  config_flag: 2,
  symbol: 3,
  event: 3,
  repo: 4,
};

const nonEmpty = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const positiveInt = (value?: number) =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;

const normPath = (value: string) =>
  value
    .trim()
    .replace(/\\/gu, "/")
    .replace(/^\/+/u, "")
    .replace(/^\.\//u, "")
    .replace(/\/{2,}/gu, "/");

const normRepo = (value: string) =>
  value
    .trim()
    .replace(/\/+$/u, "")
    .replace(/\.git$/iu, "");

const normKey = (value: string) => value.normalize("NFKC").trim().toLowerCase();

const isDomainPage = (page: Pick<BusinessGraphPageInput, "type" | "tags">) =>
  page.type.toLowerCase() === "entity" && page.tags.includes(DOMAIN_TAG);

const pageKey = (kbId: string, path: string) => `${kbId}::${normPath(path)}`;

const makeNodeId = (kind: BusinessNodeKind, key: string) => `${kind}:${key}`;

const makePageNodeId = (
  kind: "domain" | "scenario" | "shared_capability" | "page",
  kbId: string,
  path: string,
) => `${kind}:${kbId}:${normPath(path)}`;

function parseResource(
  raw: string,
  knownRepos: readonly string[],
): ParsedResource {
  const resource = raw.trim();
  const base = resource.replace(/#.*$/u, "");
  const at = base.indexOf("@");
  if (at > 0 && /^[a-z][a-z0-9+.-]*:\/\//iu.test(base)) {
    const repository = normRepo(base.slice(0, at));
    const afterAt = base.slice(at + 1);
    const slash = afterAt.indexOf("/");
    const filePath = slash > 0 ? normPath(afterAt.slice(slash + 1)) : undefined;
    return { resource, repository, filePath, fullPath: filePath };
  }
  if (base.startsWith("repo://")) {
    const rest = normPath(base.slice(7));
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const seg = rest.slice(0, slash);
      const matched = knownRepos.find(
        (repo) =>
          normKey(repo) === normKey(seg) ||
          normKey(repo).endsWith("/" + normKey(seg)),
      );
      const filePath = normPath(rest.slice(slash + 1));
      return {
        resource,
        repository: matched ?? seg,
        filePath,
        fullPath: rest,
      };
    }
    return { resource, filePath: rest, fullPath: rest };
  }
  if (
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(base) ||
    base.startsWith("doc://") ||
    base.startsWith("raw/")
  )
    return { resource };
  const cleaned = normPath(base);
  return cleaned
    ? { resource, filePath: cleaned, fullPath: cleaned }
    : { resource };
}

function readStringArray(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string[] {
  const raw =
    metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined;
  return Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === "string" && !!item)
    : [];
}

function mergeStringArrays(
  existing?: readonly string[],
  incoming?: readonly (string | undefined)[],
) {
  const next = new Set(existing ?? []);
  for (const item of incoming ?? []) {
    const value = nonEmpty(item);
    if (value) next.add(value);
  }
  return next.size ? [...next].sort((a, b) => a.localeCompare(b)) : undefined;
}

function appendMetaStrings(
  metadata: Record<string, unknown>,
  key: string,
  values: readonly (string | undefined)[],
) {
  const merged = mergeStringArrays(readStringArray(metadata, key), values);
  if (merged) metadata[key] = merged;
}

const pathChainKey = (value?: string) => {
  const clean = nonEmpty(value);
  return clean ? normKey(normPath(clean)) : undefined;
};

const resourceChainKey = (value?: string) => {
  const clean = nonEmpty(value)?.replace(/#.*$/u, "");
  return clean ? normKey(clean) : undefined;
};

function readStringMap(
  metadata: Record<string, unknown> | undefined,
  key: string,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const raw =
    metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [entryKey, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue;
    const strings = value.filter(
      (item): item is string => typeof item === "string" && Boolean(item),
    );
    if (strings.length) out.set(entryKey, strings);
  }
  return out;
}

function appendMetaStringMap(
  metadata: Record<string, unknown>,
  key: string,
  entries: ReadonlyArray<
    readonly [string | undefined, readonly (string | undefined)[]]
  >,
) {
  if (!entries.length) return;
  const map = readStringMap(metadata, key);
  let changed = false;
  for (const [rawKey, values] of entries) {
    const cleanKey = nonEmpty(rawKey);
    if (!cleanKey) continue;
    const merged = mergeStringArrays(map.get(cleanKey), values);
    if (merged) {
      map.set(cleanKey, merged);
      changed = true;
    }
  }
  if (changed) {
    const record: Record<string, string[]> = Object.create(null);
    for (const [entryKey, strings] of map) {
      record[entryKey] = strings;
    }
    metadata[key] = record;
  }
}

export function buildBusinessGraph(
  kbs: readonly BusinessGraphKbInput[],
  options?: BusinessGraphBuildOptions,
): BusinessGraph {
  const kbIds = [...new Set(kbs.map((kb) => kb.kbId).filter(Boolean))];
  const kbNames = new Map(kbs.map((kb) => [kb.kbId, kb.kbName]));
  const pageIndex = new Map<
    string,
    { kbId: string; kbName: string; page: BusinessGraphPageInput; path: string }
  >();
  const domainKeys = new Set<string>();
  const scenarioKeys = new Set<string>();
  const sharedCapKeys = new Set<string>();
  const knownReposSet = new Set<string>();

  for (const kb of kbs) {
    for (const page of kb.pages) {
      const path = normPath(page.path);
      const key = pageKey(kb.kbId, path);
      pageIndex.set(key, { kbId: kb.kbId, kbName: kb.kbName, page, path });
      if (isDomainPage(page)) domainKeys.add(key);
      if (page.scenario != null) scenarioKeys.add(key);
      if (page.tags.includes(SHARED_CAPABILITY_TAG)) sharedCapKeys.add(key);
    }
    for (const report of kb.scenarios) {
      scenarioKeys.add(pageKey(kb.kbId, report.path));
      domainKeys.add(pageKey(kb.kbId, report.domainPath));
      for (const baseline of report.repoBaselines ?? []) {
        const repo = normRepo(baseline.repository);
        if (repo) knownReposSet.add(repo);
      }
      for (const dep of report.sharedDependencies ?? []) {
        const targetKey = pageKey(dep.kbId ?? kb.kbId, dep.page);
        if (dep.kind === "scenario") scenarioKeys.add(targetKey);
        else sharedCapKeys.add(targetKey);
      }
      const allSteps = [
        ...(report.chains ?? []).flatMap((chain) => chain.steps),
        ...report.steps,
      ];
      for (const step of allSteps) {
        const targetKey = pageKey(step.refKbId ?? kb.kbId, step.page);
        if (step.refKind === "scenario") scenarioKeys.add(targetKey);
        else if (step.refKind === "shared_capability")
          sharedCapKeys.add(targetKey);
      }
    }
    for (const hint of kb.compilationArtifacts ?? []) {
      if (hint.repository) knownReposSet.add(normRepo(hint.repository));
      for (const baseline of hint.repoBaselines ?? []) {
        const repo = normRepo(baseline.repository);
        if (repo) knownReposSet.add(repo);
      }
    }
  }

  const knownRepos = [...knownReposSet].sort((a, b) => a.localeCompare(b));

  const resolvePageKind = (
    kbId: string,
    path: string,
    fallback?: StepRefKind,
  ): "domain" | "scenario" | "shared_capability" | "page" => {
    const key = pageKey(kbId, path);
    if (domainKeys.has(key)) return "domain";
    if (scenarioKeys.has(key)) return "scenario";
    if (sharedCapKeys.has(key)) return "shared_capability";
    if (fallback === "scenario") return "scenario";
    if (fallback === "shared_capability") return "shared_capability";
    return "page";
  };

  const nodesById = new Map<string, BusinessGraphNode>();
  const edgesByKey = new Map<string, BusinessGraphEdge>();

  const upsertNode = (
    input: BusinessGraphNode & {
      extraKbIds?: readonly (string | undefined)[];
      extraTags?: readonly (string | undefined)[];
      extraAliases?: readonly (string | undefined)[];
      extraRepos?: readonly (string | undefined)[];
      extraResources?: readonly (string | undefined)[];
      extraFilePaths?: readonly (string | undefined)[];
      extraControlIds?: readonly (string | undefined)[];
      extraPathChains?: ReadonlyArray<
        readonly [string | undefined, readonly (string | undefined)[]]
      >;
      extraResourceChains?: ReadonlyArray<
        readonly [string | undefined, readonly (string | undefined)[]]
      >;
    },
  ) => {
    const {
      extraKbIds,
      extraTags,
      extraAliases,
      extraRepos,
      extraResources,
      extraFilePaths,
      extraControlIds,
      extraPathChains,
      extraResourceChains,
      ...base
    } = input;
    const prev = nodesById.get(base.id);
    const metadata: Record<string, unknown> = {
      ...(prev?.metadata ?? {}),
      ...(base.metadata ?? {}),
    };
    appendMetaStrings(metadata, "kbIds", [
      prev?.kbId,
      base.kbId,
      ...(extraKbIds ?? []),
    ]);
    appendMetaStrings(metadata, "tags", extraTags ?? []);
    appendMetaStrings(metadata, "aliases", extraAliases ?? []);
    appendMetaStrings(metadata, "repositories", [
      prev?.repository,
      base.repository,
      ...(extraRepos ?? []),
    ]);
    appendMetaStrings(metadata, "resources", extraResources ?? []);
    appendMetaStrings(metadata, "filePaths", [
      prev?.path,
      base.path,
      ...(extraFilePaths ?? []),
    ]);
    appendMetaStrings(metadata, "controlIds", extraControlIds ?? []);
    appendMetaStringMap(
      metadata,
      "pathChains",
      (extraPathChains ?? []).map(([p, chains]) => [pathChainKey(p), chains]),
    );
    appendMetaStringMap(
      metadata,
      "resourceChains",
      (extraResourceChains ?? []).map(([r, chains]) => [
        resourceChainKey(r),
        chains,
      ]),
    );

    const environments = mergeStringArrays(
      prev?.environments,
      base.environments,
    );
    const chainIds = mergeStringArrays(prev?.chainIds, base.chainIds);
    const label =
      prev && prev.label !== prev.id && prev.label !== prev.path
        ? prev.label
        : (nonEmpty(base.label) ?? prev?.label ?? base.id);

    const next: BusinessGraphNode = {
      id: base.id,
      kind: prev?.kind ?? base.kind,
      label,
      ...(nonEmpty(prev?.kbId ?? base.kbId)
        ? { kbId: nonEmpty(prev?.kbId ?? base.kbId) }
        : {}),
      ...(nonEmpty(prev?.kbName ?? base.kbName)
        ? { kbName: nonEmpty(prev?.kbName ?? base.kbName) }
        : {}),
      ...(nonEmpty(prev?.path ?? base.path)
        ? { path: nonEmpty(prev?.path ?? base.path) }
        : {}),
      ...(nonEmpty(prev?.repository ?? base.repository)
        ? { repository: nonEmpty(prev?.repository ?? base.repository) }
        : {}),
      ...(nonEmpty(prev?.owner ?? base.owner)
        ? { owner: nonEmpty(prev?.owner ?? base.owner) }
        : {}),
      ...(nonEmpty(prev?.state ?? base.state)
        ? { state: nonEmpty(prev?.state ?? base.state) }
        : {}),
      ...(environments ? { environments } : {}),
      ...(chainIds ? { chainIds } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    };
    nodesById.set(base.id, next);
    return next;
  };

  const addEdge = (input: {
    from: string;
    to: string;
    type: BusinessEdgeType;
    label?: string;
    kbId?: string;
    chainId?: string;
    resource?: string;
    line?: number;
    controlIds?: readonly string[];
    metadata?: Record<string, unknown>;
  }) => {
    if (!input.from || !input.to || input.from === input.to) return;
    const chainId = nonEmpty(input.chainId);
    const key = `${input.from}|${input.type}|${input.to}|${chainId ?? ""}`;
    const prev = edgesByKey.get(key);
    const controlIds = mergeStringArrays(prev?.controlIds, input.controlIds);
    const metadata: Record<string, unknown> = {
      ...(prev?.metadata ?? {}),
      ...(input.metadata ?? {}),
    };
    const label = nonEmpty(prev?.label ?? input.label);
    const kbId = nonEmpty(prev?.kbId ?? input.kbId);
    const resource = nonEmpty(prev?.resource ?? input.resource);
    const line = positiveInt(prev?.line ?? input.line);
    const edge: BusinessGraphEdge = {
      id: `edge:${input.type}:${input.from}->${input.to}${chainId ? `#${chainId}` : ""}`,
      from: input.from,
      to: input.to,
      type: input.type,
      ...(label ? { label } : {}),
      ...(kbId ? { kbId } : {}),
      ...(chainId ? { chainId } : {}),
      ...(resource ? { resource } : {}),
      ...(line ? { line } : {}),
      ...(controlIds ? { controlIds } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    };
    edgesByKey.set(key, edge);
  };

  const ensureRepoNode = (
    rawRepository: string,
    opts?: {
      kbId?: string;
      environment?: string;
      branch?: string;
      commitSha?: string;
      configUnit?: string;
    },
  ) => {
    const repository = normRepo(rawRepository);
    if (!repository) return undefined;
    const id = makeNodeId("repo", repository);
    const metadata: Record<string, unknown> = {};
    if (nonEmpty(opts?.branch)) metadata.branch = nonEmpty(opts?.branch);
    if (nonEmpty(opts?.commitSha))
      metadata.commitSha = nonEmpty(opts?.commitSha);
    if (nonEmpty(opts?.configUnit))
      metadata.configUnit = nonEmpty(opts?.configUnit);
    upsertNode({
      id,
      kind: "repo",
      label: repository,
      repository,
      environments: opts?.environment ? [opts.environment] : undefined,
      extraKbIds: [opts?.kbId],
      metadata,
    });
    return id;
  };

  const ensureEventNode = (topic: string, kbId?: string) => {
    const clean = nonEmpty(topic);
    if (!clean) return undefined;
    const id = makeNodeId("event", clean);
    upsertNode({
      id,
      kind: "event",
      label: clean,
      extraKbIds: [kbId],
    });
    return id;
  };

  const ensureConfigFlagNode = (
    key: string,
    opts?: {
      kbId?: string;
      control?: ScenarioRuntimeControl;
      resource?: string;
    },
  ) => {
    const clean = nonEmpty(key);
    if (!clean) return undefined;
    const id = makeNodeId("config_flag", clean);
    const rawResource = opts?.control?.resource ?? opts?.resource;
    const parsed = rawResource
      ? parseResource(rawResource, knownRepos)
      : undefined;
    const metadata: Record<string, unknown> = { key: clean };
    if (opts?.control) {
      metadata.controlKind = opts.control.kind;
      metadata.condition = opts.control.condition;
      if (nonEmpty(opts.control.defaultValue))
        metadata.defaultValue = nonEmpty(opts.control.defaultValue);
    }
    upsertNode({
      id,
      kind: "config_flag",
      label: clean,
      path: parsed?.filePath,
      repository: parsed?.repository,
      environments: opts?.control?.environments,
      extraKbIds: [opts?.kbId],
      extraControlIds: [opts?.control?.id],
      extraResources: [parsed?.resource],
      extraFilePaths: [parsed?.filePath, parsed?.fullPath],
      metadata,
    });
    if (parsed?.repository) {
      const repoId = ensureRepoNode(parsed.repository, { kbId: opts?.kbId });
      if (repoId)
        addEdge({
          from: id,
          to: repoId,
          type: "calls",
          kbId: opts?.kbId,
          resource: parsed.resource,
          label: "config_source",
        });
    }
    return id;
  };

  const ensureSymbolNode = (
    name: string,
    opts?: {
      kbId?: string;
      kbName?: string;
      resource?: string;
      repository?: string;
      line?: number;
      alias?: string;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const clean = nonEmpty(name);
    if (!clean) return undefined;
    const id = makeNodeId("symbol", clean);
    const parsed = opts?.resource
      ? parseResource(opts.resource, knownRepos)
      : undefined;
    const repository =
      parsed?.repository ??
      (opts?.repository ? normRepo(opts.repository) : undefined);
    const metadata: Record<string, unknown> = { ...(opts?.metadata ?? {}) };
    if (positiveInt(opts?.line)) metadata.line = positiveInt(opts?.line);
    upsertNode({
      id,
      kind: "symbol",
      label: clean,
      kbId: opts?.kbId,
      kbName: opts?.kbName,
      path: parsed?.filePath,
      repository,
      extraKbIds: [opts?.kbId],
      extraAliases: [opts?.alias],
      extraResources: [parsed?.resource],
      extraFilePaths: [parsed?.filePath, parsed?.fullPath],
      metadata,
    });
    if (repository) {
      const repoId = ensureRepoNode(repository, { kbId: opts?.kbId });
      if (repoId)
        addEdge({
          from: id,
          to: repoId,
          type: "calls",
          kbId: opts?.kbId,
          resource: parsed?.resource,
          line: opts?.line,
          label: "repo_source",
        });
    }
    return id;
  };

  const ensurePageNode = (
    kbId: string,
    rawPath: string,
    opts?: {
      fallbackKind?: StepRefKind;
      fallbackTitle?: string;
      fallbackOwner?: string;
      fallbackState?: string;
    },
  ) => {
    const path = normPath(rawPath);
    const entry = pageIndex.get(pageKey(kbId, path));
    const kind = resolvePageKind(kbId, path, opts?.fallbackKind);
    const id = makePageNodeId(kind, kbId, path);
    const parsedSources = (entry?.page.sources ?? []).map((src) =>
      parseResource(src.resource, knownRepos),
    );
    const repos = parsedSources.flatMap((src) =>
      src.repository ? [src.repository] : [],
    );
    const filePaths = parsedSources.flatMap((src) =>
      [src.filePath, src.fullPath].filter((v): v is string => Boolean(v)),
    );
    const resources = parsedSources.map((src) => src.resource);
    const page = entry?.page;
    const state = page
      ? publicationState({
          status: page.status,
          isStale: page.isStale,
          staleAfterMs: page.staleAfterMs,
          supersededBy: page.supersededBy,
        })
      : nonEmpty(opts?.fallbackState);
    const metadata: Record<string, unknown> = {};
    if (nonEmpty(page?.description))
      metadata.description = nonEmpty(page?.description);
    upsertNode({
      id,
      kind,
      label: nonEmpty(page?.title ?? opts?.fallbackTitle) ?? path,
      kbId,
      kbName: entry?.kbName ?? kbNames.get(kbId),
      path,
      owner: nonEmpty(page?.domainOwner ?? opts?.fallbackOwner),
      state,
      repository: repos[0],
      extraTags: page?.tags,
      extraAliases: page?.aliases,
      extraRepos: repos,
      extraResources: resources,
      extraFilePaths: filePaths,
      metadata,
    });
    for (const src of parsedSources) {
      if (!src.repository) continue;
      const repoId = ensureRepoNode(src.repository, { kbId });
      if (repoId)
        addEdge({
          from: id,
          to: repoId,
          type: "calls",
          kbId,
          resource: src.resource,
          label: "source",
        });
    }
    return { id, kind, parsedSources };
  };

  const resolveEndpoint = (
    kbId: string,
    kbName: string,
    raw: string,
    opts?: {
      resource?: string;
      repository?: string;
      line?: number;
      alias?: string;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const clean = nonEmpty(raw);
    if (!clean) return undefined;
    if (clean.endsWith(".md") && pageIndex.has(pageKey(kbId, clean))) {
      return ensurePageNode(kbId, clean).id;
    }
    return ensureSymbolNode(clean, { kbId, kbName, ...opts });
  };

  for (const kb of kbs) {
    for (const page of kb.pages) {
      const path = normPath(page.path);
      const kind = resolvePageKind(kb.kbId, path);
      if (
        kind === "domain" ||
        kind === "scenario" ||
        kind === "shared_capability"
      ) {
        ensurePageNode(kb.kbId, path);
      }
    }

    for (const report of kb.scenarios) {
      const scenarioPath = normPath(report.path);
      const domainPath = normPath(report.domainPath);
      const domainNode = ensurePageNode(kb.kbId, domainPath, {
        fallbackTitle: report.domain,
      });
      const domainId = makePageNodeId("domain", kb.kbId, domainPath);
      if (domainNode.id !== domainId) {
        upsertNode({
          id: domainId,
          kind: "domain",
          label: nonEmpty(report.domain) ?? domainPath,
          kbId: kb.kbId,
          kbName: kb.kbName,
          path: domainPath,
        });
      }

      const scenarioPage = pageIndex.get(pageKey(kb.kbId, scenarioPath))?.page;
      const scenarioId = makePageNodeId("scenario", kb.kbId, scenarioPath);
      const baselineRepos = (report.repoBaselines ?? [])
        .map((b) => normRepo(b.repository))
        .filter(Boolean);
      const parsedEvidence = report.evidence.map((ev) => ({
        ev,
        parsed: parseResource(ev.resource, knownRepos),
      }));
      const evidenceRepos = parsedEvidence.flatMap(({ parsed }) =>
        parsed.repository ? [parsed.repository] : [],
      );
      const allRepos = [...new Set([...baselineRepos, ...evidenceRepos])];
      const environments = mergeStringArrays(
        [],
        [
          report.research?.environment,
          ...(report.controls ?? []).flatMap((c) => c.environments),
          ...(report.claimBindings ?? []).map((b) => b.environment),
          ...(report.repoBaselines ?? []).map((b) => b.environment),
        ],
      );
      const chainIds = mergeStringArrays(
        [],
        [
          ...(report.chains ?? []).map((c) => c.id),
          ...report.steps.map((s) => s.chainId),
          ...(report.sharedDependencies ?? []).map((d) => d.chainId),
          ...(report.claimBindings ?? []).map((b) => b.chainId),
        ],
      );
      const directEvidence = parsedEvidence.filter(
        ({ ev }) => normPath(ev.page) === scenarioPath,
      );
      upsertNode({
        id: scenarioId,
        kind: "scenario",
        label: nonEmpty(report.title) ?? scenarioPath,
        kbId: kb.kbId,
        kbName: kb.kbName,
        path: scenarioPath,
        owner: nonEmpty(report.owner),
        state: nonEmpty(report.state),
        repository: allRepos[0],
        environments,
        chainIds,
        extraTags: scenarioPage?.tags,
        extraAliases: report.aliases,
        extraRepos: allRepos,
        extraResources: directEvidence.map(({ parsed }) => parsed.resource),
        extraFilePaths: directEvidence.flatMap(({ parsed }) =>
          [parsed.filePath, parsed.fullPath].filter((v): v is string =>
            Boolean(v),
          ),
        ),
        metadata: {
          domain: report.domain,
          domainPath,
        },
      });

      addEdge({
        from: domainId,
        to: scenarioId,
        type: "owns_scenario",
        kbId: kb.kbId,
      });

      const controlChains = new Map<string, Set<string>>();
      const addControlChain = (controlId: string, chainId?: string) => {
        const cleanChain = nonEmpty(chainId);
        if (!cleanChain) return;
        const set = controlChains.get(controlId) ?? new Set<string>();
        set.add(cleanChain);
        controlChains.set(controlId, set);
      };
      for (const chain of report.chains ?? []) {
        for (const controlId of chain.controlIds ?? []) {
          addControlChain(controlId, chain.id);
        }
      }
      for (const binding of report.claimBindings ?? []) {
        for (const controlId of binding.controlIds ?? []) {
          addControlChain(controlId, binding.chainId);
        }
      }

      const seenChainSteps = new Set<string>();
      const ruleDocChains = new Map<string, Set<string>>();
      const processStep = (
        step: ScenarioStep,
        chainId?: string,
        controlIds?: readonly string[],
      ) => {
        const effectiveChainId = nonEmpty(step.chainId ?? chainId);
        const targetKbId = nonEmpty(step.refKbId) ?? kb.kbId;
        const targetPath = normPath(step.page);
        const stepSignature = `${targetKbId}|${targetPath}|${step.symbol ?? ""}|${step.direction ?? ""}|${step.refKind ?? ""}`;
        if (!effectiveChainId && seenChainSteps.has(stepSignature)) return;
        if (effectiveChainId) seenChainSteps.add(stepSignature);

        const sym = nonEmpty(step.symbol);
        const resolvedKind = resolvePageKind(
          targetKbId,
          targetPath,
          step.refKind,
        );
        const isEventStep =
          Boolean(sym) &&
          (step.direction === "publishes" ||
            step.direction === "consumes" ||
            step.kind === "event");
        const isConfigStep =
          Boolean(sym) &&
          (step.direction === "gated_by" || step.kind === "config");
        const hasRuntimePageEdge =
          resolvedKind !== "page" ||
          isEventStep ||
          isConfigStep ||
          Boolean(sym) ||
          step.direction === "publishes" ||
          step.direction === "consumes" ||
          step.direction === "gated_by" ||
          (step.kind !== "rule" &&
            (step.direction === "calls" ||
              step.direction === "writes" ||
              step.direction === "compensates"));

        if (!hasRuntimePageEdge) {
          const docPage =
            pageIndex.get(pageKey(targetKbId, targetPath))?.page ??
            (targetKbId !== kb.kbId
              ? options?.crossKbLookup?.(targetKbId, targetPath)
              : undefined);
          const parsedSources = (docPage?.sources ?? []).flatMap((src) => {
            const extra = options?.crossKbSourceLookup?.(
              targetKbId,
              src.resource,
            );
            const extraList =
              typeof extra === "string" ? [extra] : (extra ?? []);
            const resources = [
              ...new Set(
                [src.resource, ...extraList]
                  .map(nonEmpty)
                  .filter((v): v is string => Boolean(v)),
              ),
            ];
            return resources.map((resource) =>
              parseResource(resource, knownRepos),
            );
          });
          const docRepos = parsedSources.flatMap((src) =>
            src.repository ? [src.repository] : [],
          );
          const attachedPaths = [
            targetPath,
            ...parsedSources.flatMap((src) =>
              [src.filePath, src.fullPath].filter((v): v is string =>
                Boolean(v),
              ),
            ),
          ];
          const attachedResources = parsedSources.map((src) => src.resource);
          if (effectiveChainId) {
            const docKey = pageKey(targetKbId, targetPath);
            const chains = ruleDocChains.get(docKey) ?? new Set<string>();
            chains.add(effectiveChainId);
            ruleDocChains.set(docKey, chains);
          }
          upsertNode({
            id: scenarioId,
            kind: "scenario",
            label: nodesById.get(scenarioId)?.label ?? scenarioPath,
            extraRepos: docRepos,
            extraResources: attachedResources,
            extraFilePaths: attachedPaths,
            ...(effectiveChainId
              ? {
                  extraPathChains: attachedPaths.map((p) => [
                    p,
                    [effectiveChainId],
                  ]),
                  extraResourceChains: attachedResources.map((r) => [
                    r,
                    [effectiveChainId],
                  ]),
                }
              : {}),
          });
          return;
        }

        const target = ensurePageNode(targetKbId, targetPath, {
          fallbackKind: step.refKind,
          fallbackTitle: step.title,
          fallbackState: step.state,
        });
        const firstSource = target.parsedSources[0];

        const baseEdgeType: BusinessEdgeType =
          target.kind === "scenario" || step.refKind === "scenario"
            ? "depends_on_scenario"
            : target.kind === "shared_capability" ||
                step.refKind === "shared_capability"
              ? "uses_shared_capability"
              : step.direction === "publishes"
                ? "publishes"
                : step.direction === "consumes"
                  ? "consumes"
                  : step.direction === "gated_by"
                    ? "gated_by"
                    : "calls";

        const stepMeta: Record<string, unknown> = {};
        if (step.direction) stepMeta.stepDirection = step.direction;
        if (step.kind) stepMeta.dependencyKind = step.kind;

        if (isEventStep && sym) {
          const eventId = ensureEventNode(sym, kb.kbId);
          const eventEdgeType: BusinessEdgeType =
            step.direction === "consumes" ? "consumes" : "publishes";
          if (eventId) {
            addEdge({
              from: scenarioId,
              to: eventId,
              type: eventEdgeType,
              kbId: kb.kbId,
              chainId: effectiveChainId,
              label: step.action,
              controlIds,
              metadata: stepMeta,
            });
            if (target.kind === "page") {
              addEdge({
                from: target.id,
                to: eventId,
                type: eventEdgeType,
                kbId: targetKbId,
                chainId: effectiveChainId,
                label: step.action,
                controlIds,
              });
            }
          }
          addEdge({
            from: scenarioId,
            to: target.id,
            type:
              target.kind === "scenario"
                ? "depends_on_scenario"
                : target.kind === "shared_capability"
                  ? "uses_shared_capability"
                  : "calls",
            kbId: kb.kbId,
            chainId: effectiveChainId,
            label: step.action,
            controlIds,
            metadata: stepMeta,
          });
          return;
        }

        if (isConfigStep && sym) {
          const flagId = ensureConfigFlagNode(sym, {
            kbId: kb.kbId,
            resource: firstSource?.resource,
          });
          if (flagId) {
            addEdge({
              from: scenarioId,
              to: flagId,
              type: "gated_by",
              kbId: kb.kbId,
              chainId: effectiveChainId,
              label: step.action,
              controlIds,
              metadata: stepMeta,
            });
          }
          addEdge({
            from: scenarioId,
            to: target.id,
            type:
              target.kind === "scenario"
                ? "depends_on_scenario"
                : target.kind === "shared_capability"
                  ? "uses_shared_capability"
                  : "calls",
            kbId: kb.kbId,
            chainId: effectiveChainId,
            label: step.action,
            controlIds,
            metadata: stepMeta,
          });
          return;
        }

        addEdge({
          from: scenarioId,
          to: target.id,
          type: baseEdgeType,
          kbId: kb.kbId,
          chainId: effectiveChainId,
          label: step.action,
          controlIds,
          metadata: stepMeta,
        });

        if (sym) {
          const symbolId = ensureSymbolNode(sym, {
            kbId: targetKbId,
            kbName: kbNames.get(targetKbId),
            resource: firstSource?.resource,
          });
          if (symbolId) {
            addEdge({
              from: scenarioId,
              to: symbolId,
              type: "calls",
              kbId: kb.kbId,
              chainId: effectiveChainId,
              label: step.action,
              controlIds,
              metadata: stepMeta,
            });
            if (target.kind === "page" || target.kind === "shared_capability") {
              addEdge({
                from: target.id,
                to: symbolId,
                type: "calls",
                kbId: targetKbId,
                chainId: effectiveChainId,
                label: step.action,
                controlIds,
              });
            }
          }
        }
      };

      for (const chain of report.chains ?? []) {
        for (const step of chain.steps) {
          processStep(step, chain.id, chain.controlIds);
        }
      }
      for (const step of report.steps) {
        processStep(step, step.chainId);
      }

      for (const dep of report.sharedDependencies ?? []) {
        const targetKbId = nonEmpty(dep.kbId) ?? kb.kbId;
        const target = ensurePageNode(targetKbId, dep.page, {
          fallbackKind: dep.kind,
          fallbackTitle: dep.title,
        });
        addEdge({
          from: scenarioId,
          to: target.id,
          type:
            target.kind === "scenario"
              ? "depends_on_scenario"
              : "uses_shared_capability",
          kbId: kb.kbId,
          chainId: dep.chainId,
          label: dep.role,
        });
      }

      for (const ctrl of report.controls ?? []) {
        const flagId = ensureConfigFlagNode(ctrl.key, {
          kbId: kb.kbId,
          control: ctrl,
        });
        if (!flagId) continue;
        const scopedChains = controlChains.get(ctrl.id);
        if (scopedChains?.size) {
          for (const chainId of scopedChains) {
            addEdge({
              from: scenarioId,
              to: flagId,
              type: "gated_by",
              kbId: kb.kbId,
              chainId,
              controlIds: [ctrl.id],
              resource: ctrl.resource,
              label: ctrl.condition,
            });
          }
        } else {
          addEdge({
            from: scenarioId,
            to: flagId,
            type: "gated_by",
            kbId: kb.kbId,
            controlIds: [ctrl.id],
            resource: ctrl.resource,
            label: ctrl.condition,
          });
        }
      }

      const linkedScenarioRepos = new Set<string>();
      for (const baseline of report.repoBaselines ?? []) {
        const repoId = ensureRepoNode(baseline.repository, {
          kbId: kb.kbId,
          environment: baseline.environment,
          branch: baseline.branch,
          commitSha: baseline.commitSha,
          configUnit: baseline.configUnit,
        });
        if (!repoId) continue;
        linkedScenarioRepos.add(repoId);
        addEdge({
          from: scenarioId,
          to: repoId,
          type: "calls",
          kbId: kb.kbId,
          label: "repo_baseline",
          metadata: {
            relation: "repo_baseline",
            commitSha: baseline.commitSha,
            ...(baseline.branch ? { branch: baseline.branch } : {}),
          },
        });
      }

      for (const binding of report.claimBindings ?? []) {
        const parsed = parseResource(binding.resource, knownRepos);
        if (parsed.repository) {
          const repoId = ensureRepoNode(parsed.repository, {
            kbId: kb.kbId,
            environment: binding.environment,
          });
          if (repoId && !linkedScenarioRepos.has(repoId)) {
            linkedScenarioRepos.add(repoId);
            addEdge({
              from: scenarioId,
              to: repoId,
              type: "calls",
              kbId: kb.kbId,
              chainId: binding.chainId,
              resource: parsed.resource,
              label: "claim_binding",
            });
          }
        }
      }

      for (const { ev, parsed } of parsedEvidence) {
        const evPagePath = normPath(ev.page);
        const citedPaths = [
          ...new Set([
            evPagePath,
            ...ev.citations.map((c) => normPath(c.page)),
          ]),
        ];
        const evSourcePaths = [parsed.filePath, parsed.fullPath].filter(
          (v): v is string => Boolean(v),
        );
        const evSourceChains = [
          ...new Set(
            citedPaths.flatMap((citedPath) => [
              ...(ruleDocChains.get(pageKey(kb.kbId, citedPath)) ?? []),
            ]),
          ),
        ];
        const plainRuleDocPaths: string[] = [];
        const plainRuleDocPathChains: Array<readonly [string, string[]]> = [];

        for (const citedPath of citedPaths) {
          if (
            citedPath === scenarioPath ||
            !pageIndex.has(pageKey(kb.kbId, citedPath))
          )
            continue;
          const citedKind = resolvePageKind(kb.kbId, citedPath);
          const citedNodeId = makePageNodeId(citedKind, kb.kbId, citedPath);
          if (citedKind !== "page" || nodesById.has(citedNodeId)) {
            const citedPage = ensurePageNode(kb.kbId, citedPath);
            upsertNode({
              id: citedPage.id,
              kind: citedPage.kind,
              label: nodesById.get(citedPage.id)?.label ?? citedPath,
              repository: parsed.repository,
              extraRepos: [parsed.repository],
              extraResources: [parsed.resource],
              extraFilePaths: [parsed.filePath, parsed.fullPath],
            });
            if (parsed.repository) {
              const repoId = ensureRepoNode(parsed.repository, {
                kbId: kb.kbId,
              });
              if (repoId) {
                addEdge({
                  from: citedPage.id,
                  to: repoId,
                  type: "calls",
                  kbId: kb.kbId,
                  resource: parsed.resource,
                  label: "evidence",
                });
              }
            }
          } else {
            plainRuleDocPaths.push(citedPath);
            const chains = [
              ...(ruleDocChains.get(pageKey(kb.kbId, citedPath)) ?? []),
            ];
            if (chains.length) {
              plainRuleDocPathChains.push([citedPath, chains]);
            }
          }
        }

        if (plainRuleDocPaths.length || evSourceChains.length) {
          upsertNode({
            id: scenarioId,
            kind: "scenario",
            label: nodesById.get(scenarioId)?.label ?? scenarioPath,
            extraRepos: [parsed.repository],
            extraResources: [parsed.resource],
            extraFilePaths: [...plainRuleDocPaths, ...evSourcePaths],
            extraPathChains: [
              ...plainRuleDocPathChains,
              ...(evSourceChains.length
                ? evSourcePaths.map((p) => [p, evSourceChains] as const)
                : []),
            ],
            ...(evSourceChains.length
              ? {
                  extraResourceChains: [[parsed.resource, evSourceChains]],
                }
              : {}),
          });
        }
        if (parsed.repository) {
          const repoId = ensureRepoNode(parsed.repository, { kbId: kb.kbId });
          if (repoId && !linkedScenarioRepos.has(repoId)) {
            linkedScenarioRepos.add(repoId);
            addEdge({
              from: scenarioId,
              to: repoId,
              type: "calls",
              kbId: kb.kbId,
              resource: parsed.resource,
              label: "evidence",
            });
          }
        }
      }
    }

    for (const hint of kb.compilationArtifacts ?? []) {
      const scenarioId = hint.scenarioPath
        ? makePageNodeId("scenario", kb.kbId, hint.scenarioPath)
        : undefined;
      const validScenarioId =
        scenarioId && nodesById.has(scenarioId) ? scenarioId : undefined;

      for (const baseline of hint.repoBaselines ?? []) {
        const repoId = ensureRepoNode(baseline.repository, {
          kbId: kb.kbId,
          environment: baseline.environment,
          branch: baseline.branch,
          commitSha: baseline.commitSha,
          configUnit: baseline.configUnit,
        });
        if (repoId && validScenarioId) {
          addEdge({
            from: validScenarioId,
            to: repoId,
            type: "calls",
            kbId: kb.kbId,
            chainId: hint.chainId,
            label: "repo_baseline",
          });
        }
      }

      const callChains = hint.callChains ?? [];
      const chainTargets = new Set<string>();
      const chainPairs: Array<{
        fromId: string;
        toId: string;
        call: ScenarioCallChain;
      }> = [];
      for (const call of callChains) {
        const fromId = resolveEndpoint(kb.kbId, kb.kbName, call.from, {
          resource: call.resource,
          repository: hint.repository,
          line: call.line,
        });
        const toId = resolveEndpoint(kb.kbId, kb.kbName, call.to, {
          resource: call.resource,
          repository: hint.repository,
          line: call.line,
          alias: call.symbol !== call.to ? call.symbol : undefined,
        });
        if (!fromId || !toId) continue;
        chainTargets.add(toId);
        chainPairs.push({ fromId, toId, call });
        addEdge({
          from: fromId,
          to: toId,
          type: "calls",
          kbId: kb.kbId,
          chainId: hint.chainId,
          label: call.symbol,
          resource: call.resource,
          line: call.line,
          metadata: { callKind: call.kind },
        });
      }
      if (validScenarioId && chainPairs.length) {
        const roots = chainPairs.filter(
          ({ fromId }) => !chainTargets.has(fromId),
        );
        const attach = roots.length ? roots : [chainPairs[0]!];
        for (const { fromId, call } of attach) {
          addEdge({
            from: validScenarioId,
            to: fromId,
            type: "calls",
            kbId: kb.kbId,
            chainId: hint.chainId,
            resource: call.resource,
            line: call.line,
          });
        }
      }

      for (const rc of hint.reverseCallers ?? []) {
        const callerId = resolveEndpoint(kb.kbId, kb.kbName, rc.caller, {
          resource: rc.resource,
          repository: hint.repository,
          line: rc.line,
        });
        const targetId = resolveEndpoint(kb.kbId, kb.kbName, rc.target, {
          repository: hint.repository,
        });
        if (!callerId || !targetId) continue;
        addEdge({
          from: callerId,
          to: targetId,
          type: "calls",
          kbId: kb.kbId,
          chainId: hint.chainId,
          resource: rc.resource,
          line: rc.line,
        });
      }

      for (const mq of hint.mqConsumers ?? []) {
        const eventId = ensureEventNode(mq.topic, kb.kbId);
        const handlerId = resolveEndpoint(kb.kbId, kb.kbName, mq.handler, {
          resource: mq.resource,
          repository: hint.repository,
          line: mq.line,
          metadata: { mqRole: mq.role, topic: mq.topic },
        });
        if (!eventId || !handlerId) continue;
        const edgeType: BusinessEdgeType =
          mq.role === "publisher" ? "publishes" : "consumes";
        addEdge({
          from: handlerId,
          to: eventId,
          type: edgeType,
          kbId: kb.kbId,
          chainId: hint.chainId,
          label: mq.topic,
          resource: mq.resource,
          line: mq.line,
        });
        if (validScenarioId) {
          addEdge({
            from: validScenarioId,
            to: handlerId,
            type: "calls",
            kbId: kb.kbId,
            chainId: hint.chainId,
            resource: mq.resource,
            line: mq.line,
          });
          addEdge({
            from: validScenarioId,
            to: eventId,
            type: edgeType,
            kbId: kb.kbId,
            chainId: hint.chainId,
            label: mq.topic,
            resource: mq.resource,
            line: mq.line,
          });
        }
      }

      for (const reg of hint.registrations ?? []) {
        const targetId = resolveEndpoint(kb.kbId, kb.kbName, reg.target, {
          resource: reg.resource,
          repository: hint.repository,
          line: reg.line,
          metadata: { registrationKind: reg.kind },
        });
        if (targetId && validScenarioId) {
          addEdge({
            from: validScenarioId,
            to: targetId,
            type: "calls",
            kbId: kb.kbId,
            chainId: hint.chainId,
            label: reg.kind,
            resource: reg.resource,
            line: reg.line,
          });
        }
      }

      for (const comp of hint.compensations ?? []) {
        const symbolId = ensureSymbolNode(comp.symbol, {
          kbId: kb.kbId,
          kbName: kb.kbName,
          resource: comp.resource,
          repository: hint.repository,
          line: comp.line,
          metadata: { compensationKind: comp.kind },
        });
        if (symbolId && validScenarioId) {
          addEdge({
            from: validScenarioId,
            to: symbolId,
            type: "calls",
            kbId: kb.kbId,
            chainId: hint.chainId,
            label: comp.kind,
            resource: comp.resource,
            line: comp.line,
          });
        }
      }

      for (const ctrl of hint.detectedControls ?? []) {
        const flagId = ensureConfigFlagNode(ctrl.key, {
          kbId: kb.kbId,
          control: ctrl,
        });
        if (flagId && validScenarioId) {
          addEdge({
            from: validScenarioId,
            to: flagId,
            type: "gated_by",
            kbId: kb.kbId,
            chainId: hint.chainId,
            controlIds: [ctrl.id],
            resource: ctrl.resource,
            label: ctrl.condition,
          });
        }
      }
    }
  }

  const nodes = [...nodesById.values()].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const edges = [...edgesByKey.values()].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const outgoing = new Map<string, BusinessGraphEdge[]>();
  const incoming = new Map<string, BusinessGraphEdge[]>();
  for (const edge of edges) {
    const out = outgoing.get(edge.from) ?? [];
    out.push(edge);
    outgoing.set(edge.from, out);
    const inc = incoming.get(edge.to) ?? [];
    inc.push(edge);
    incoming.set(edge.to, inc);
  }

  return {
    kbIds,
    nodes,
    edges,
    nodesById,
    outgoing,
    incoming,
  };
}

function nodeInKbScope(
  node: BusinessGraphNode,
  allowedKbs: ReadonlySet<string> | undefined,
) {
  if (!allowedKbs) return true;
  if (
    node.kind === "domain" ||
    node.kind === "scenario" ||
    node.kind === "shared_capability" ||
    node.kind === "page"
  ) {
    return node.kbId ? allowedKbs.has(node.kbId) : true;
  }
  const metaKbs = readStringArray(node.metadata, "kbIds");
  if (metaKbs.length) return metaKbs.some((id) => allowedKbs.has(id));
  return node.kbId ? allowedKbs.has(node.kbId) : true;
}

export function expandBusinessGraph(
  graph: BusinessGraph,
  query: BusinessGraphQuery = {},
): BusinessGraphResponse {
  const allowedKbs = query.kbIds?.length ? new Set(query.kbIds) : undefined;
  const scopeKbIds = allowedKbs
    ? [...allowedKbs].filter(Boolean)
    : [...graph.kbIds];
  const allowedEdges = query.edgeTypes?.length
    ? new Set(query.edgeTypes)
    : undefined;
  const allowedKinds = query.nodeKinds?.length
    ? new Set(query.nodeKinds)
    : undefined;
  const mode =
    query.includeWorkspace || scopeKbIds.length > 1 ? "workspace" : "kb";

  const nodeAllowed = (node: BusinessGraphNode) =>
    nodeInKbScope(node, allowedKbs);
  const edgeAllowed = (edge: BusinessGraphEdge) =>
    !allowedEdges || allowedEdges.has(edge.type);

  const rawLayers = new Map<string, number>();
  const direction: GraphDirection = query.direction ?? "both";
  const depth = query.depth ? Math.min(3, Math.max(1, query.depth)) : 2;

  if (query.rootId) {
    const root = graph.nodesById.get(query.rootId);
    if (root && nodeAllowed(root)) {
      rawLayers.set(root.id, 0);
      const queue: Array<{ id: string; hop: number }> = [
        { id: root.id, hop: 0 },
      ];
      for (let idx = 0; idx < queue.length; idx++) {
        const current = queue[idx]!;
        if (current.hop >= depth) continue;
        if (direction === "forward" || direction === "both") {
          for (const edge of graph.outgoing.get(current.id) ?? []) {
            if (!edgeAllowed(edge)) continue;
            const target = graph.nodesById.get(edge.to);
            if (!target || !nodeAllowed(target) || rawLayers.has(target.id))
              continue;
            rawLayers.set(target.id, current.hop + 1);
            queue.push({ id: target.id, hop: current.hop + 1 });
          }
        }
        if (direction === "reverse" || direction === "both") {
          for (const edge of graph.incoming.get(current.id) ?? []) {
            if (!edgeAllowed(edge)) continue;
            const source = graph.nodesById.get(edge.from);
            if (!source || !nodeAllowed(source) || rawLayers.has(source.id))
              continue;
            rawLayers.set(source.id, current.hop + 1);
            queue.push({ id: source.id, hop: current.hop + 1 });
          }
        }
      }
    }
  } else {
    for (const node of graph.nodes) {
      if (!nodeAllowed(node)) continue;
      rawLayers.set(node.id, DEFAULT_LAYER_BY_KIND[node.kind]);
    }
  }

  const keptNodes = graph.nodes.filter(
    (node) =>
      rawLayers.has(node.id) && (!allowedKinds || allowedKinds.has(node.kind)),
  );
  const keptIds = new Set(keptNodes.map((node) => node.id));
  const keptEdges = graph.edges.filter(
    (edge) =>
      edgeAllowed(edge) && keptIds.has(edge.from) && keptIds.has(edge.to),
  );

  const layers: Record<string, number> = {};
  const countsByKind: Record<string, number> = {};
  const countsByEdgeType: Record<string, number> = {};
  for (const node of keptNodes) {
    layers[node.id] = rawLayers.get(node.id) ?? 0;
    countsByKind[node.kind] = (countsByKind[node.kind] ?? 0) + 1;
  }
  for (const edge of keptEdges) {
    countsByEdgeType[edge.type] = (countsByEdgeType[edge.type] ?? 0) + 1;
  }

  return {
    scope: {
      mode,
      kbIds: scopeKbIds,
      ...(query.rootId ? { rootId: query.rootId, depth, direction } : {}),
      ...(!query.rootId && query.depth !== undefined
        ? { depth: query.depth }
        : {}),
      ...(!query.rootId && query.direction
        ? { direction: query.direction }
        : {}),
    },
    nodes: keptNodes,
    edges: keptEdges,
    layers,
    countsByKind,
    countsByEdgeType,
  };
}

function kindAllowedForTarget(
  nodeKind: BusinessNodeKind,
  targetKind: ImpactTargetKind,
) {
  if (targetKind === "auto") return true;
  if (targetKind === "file") return nodeKind !== "event";
  return nodeKind === targetKind;
}

function resolveImpactTargets(
  graph: BusinessGraph,
  target: string,
  targetKind: ImpactTargetKind,
  allowedKbs: ReadonlySet<string> | undefined,
): ResolvedTarget[] {
  const raw = target.trim();
  if (!raw) return [];
  const rawKey = normKey(raw);
  const pathTarget = normPath(raw.replace(/#.*$/u, ""));
  const pathKey = normKey(pathTarget);
  const repoKey = normKey(normRepo(raw));
  const strippedBase = raw.replace(/#.*$/u, "");
  const strippedKey = normKey(strippedBase);

  const buckets: [
    Map<string, ResolvedTarget>,
    Map<string, ResolvedTarget>,
    Map<string, ResolvedTarget>,
    Map<string, ResolvedTarget>,
  ] = [new Map(), new Map(), new Map(), new Map()];

  const add = (
    tier: 0 | 1 | 2 | 3,
    nodeId: string,
    matchedViaSource: boolean,
    matchedChains?: readonly string[],
  ) => {
    const existing = buckets[tier].get(nodeId);
    const mergedChains = mergeStringArrays(
      existing?.matchedChains,
      matchedChains,
    );
    if (!existing || (existing.matchedViaSource && !matchedViaSource)) {
      buckets[tier].set(nodeId, {
        nodeId,
        matchedViaSource,
        ...(mergedChains ? { matchedChains: mergedChains } : {}),
      });
    } else if (mergedChains) {
      buckets[tier].set(nodeId, {
        ...existing,
        matchedChains: mergedChains,
      });
    }
  };

  for (const node of graph.nodes) {
    if (!nodeInKbScope(node, allowedKbs)) continue;
    if (!kindAllowedForTarget(node.kind, targetKind)) continue;

    if (node.id === raw) {
      add(0, node.id, false);
      continue;
    }

    const labelKey = normKey(node.label);
    const nodePathKey = node.path ? normKey(normPath(node.path)) : undefined;
    const nodeRepoKey = node.repository
      ? normKey(normRepo(node.repository))
      : undefined;
    const aliases = readStringArray(node.metadata, "aliases").map(normKey);
    const controlIds = readStringArray(node.metadata, "controlIds").map(
      normKey,
    );
    const resources = readStringArray(node.metadata, "resources").map((r) =>
      normKey(r.replace(/#.*$/u, "")),
    );
    const filePaths = readStringArray(node.metadata, "filePaths").map((p) =>
      normKey(normPath(p)),
    );
    const sourceOnlyPaths = filePaths.filter((p) => p !== nodePathKey);
    const pathChains = readStringMap(node.metadata, "pathChains");
    const resourceChains = readStringMap(node.metadata, "resourceChains");
    const exactSourceChains = () =>
      mergeStringArrays(
        pathKey !== nodePathKey ? pathChains.get(pathKey) : undefined,
        resourceChains.get(strippedKey),
      );
    const suffixSourceChains = () => {
      const suffix = "/" + pathKey;
      return mergeStringArrays(
        [...pathChains.entries()].flatMap(([p, chains]) =>
          p !== nodePathKey && p.endsWith(suffix) ? chains : [],
        ),
        [...resourceChains.entries()].flatMap(([r, chains]) =>
          r.endsWith(suffix) ? chains : [],
        ),
      );
    };

    if (targetKind === "file") {
      if (
        (nodePathKey && nodePathKey === pathKey) ||
        (node.kind === "repo" && nodeRepoKey === repoKey)
      ) {
        add(
          1,
          node.id,
          node.kind === "scenario" ||
            node.kind === "shared_capability" ||
            node.kind === "domain",
        );
        continue;
      }
      if (
        sourceOnlyPaths.includes(pathKey) ||
        resources.includes(strippedKey)
      ) {
        add(
          1,
          node.id,
          node.kind !== "symbol" && node.kind !== "config_flag",
          exactSourceChains(),
        );
        continue;
      }
      if (
        (nodePathKey && nodePathKey.endsWith("/" + pathKey)) ||
        sourceOnlyPaths.some((p) => p.endsWith("/" + pathKey)) ||
        resources.some((r) => r.endsWith("/" + pathKey))
      ) {
        add(
          2,
          node.id,
          node.kind !== "symbol" && node.kind !== "config_flag",
          suffixSourceChains(),
        );
      }
      continue;
    }

    if (
      labelKey === rawKey ||
      (nodePathKey && nodePathKey === pathKey) ||
      (node.kind === "repo" && nodeRepoKey === repoKey) ||
      aliases.includes(rawKey) ||
      (node.kind === "config_flag" && controlIds.includes(rawKey))
    ) {
      add(1, node.id, false);
      continue;
    }

    if (sourceOnlyPaths.includes(pathKey) || resources.includes(strippedKey)) {
      add(
        1,
        node.id,
        node.kind !== "symbol" && node.kind !== "config_flag",
        exactSourceChains(),
      );
      continue;
    }

    if (
      (nodePathKey && nodePathKey.endsWith("/" + pathKey)) ||
      sourceOnlyPaths.some((p) => p.endsWith("/" + pathKey)) ||
      resources.some((r) => r.endsWith("/" + pathKey)) ||
      (node.kind === "symbol" &&
        (labelKey.endsWith("." + rawKey) ||
          labelKey.endsWith("/" + rawKey) ||
          labelKey.endsWith(":" + rawKey))) ||
      (node.kind === "repo" &&
        nodeRepoKey &&
        nodeRepoKey.endsWith("/" + repoKey))
    ) {
      const viaSource =
        node.kind !== "symbol" &&
        node.kind !== "config_flag" &&
        !(nodePathKey && nodePathKey.endsWith("/" + pathKey));
      add(2, node.id, viaSource, viaSource ? suffixSourceChains() : undefined);
      continue;
    }

    if (
      rawKey.length >= 2 &&
      (labelKey.includes(rawKey) ||
        aliases.some((alias) => alias.includes(rawKey)))
    ) {
      add(3, node.id, false);
    }
  }

  for (const bucket of buckets) {
    if (bucket.size) {
      return [...bucket.values()].sort((a, b) =>
        a.nodeId.localeCompare(b.nodeId),
      );
    }
  }
  return [];
}

export function analyzeBusinessImpact(
  graph: BusinessGraph,
  query: ImpactAnalysisQuery,
): ImpactAnalysisResponse {
  const direction: GraphDirection = query.direction ?? "reverse";
  const targetKind: ImpactTargetKind = query.targetKind ?? "auto";
  const maxDepth = Math.min(4, Math.max(1, query.maxDepth ?? 4));
  const allowedKbs = query.kbIds?.length ? new Set(query.kbIds) : undefined;
  const target = query.target.trim();

  const resolved = resolveImpactTargets(graph, target, targetKind, allowedKbs);
  const resolvedNodeIds = resolved.map((item) => item.nodeId);
  const resolvedById = new Map(resolved.map((item) => [item.nodeId, item]));

  if (!resolved.length) {
    return {
      target: target || query.target,
      resolvedNodeIds: [],
      direction,
      impactedDomains: [],
      impactedScenarios: [],
      impactedRepos: [],
      impactedConsumers: [],
      impactedSharedCapabilities: [],
      traversalPaths: [],
    };
  }

  const visitedHops = new Map<string, number>();
  const bestPaths = new Map<string, ImpactTraversalPath>();
  const scenarioAccum = new Map<
    string,
    {
      hops: number;
      chains: Set<string>;
      viaEdges: Set<BusinessEdgeType>;
    }
  >();
  const consumerAccum = new Map<
    string,
    {
      hops: number;
      viaEdge: BusinessEdgeType;
      topic?: string;
    }
  >();
  const repoAccum = new Map<
    string,
    {
      nodeId: string;
      repository: string;
      hops: number;
      kbIds: Set<string>;
    }
  >();

  const recordRepo = (
    repoNodeId: string,
    repository: string,
    hops: number,
    kbIds: readonly (string | undefined)[],
  ) => {
    const cleanRepo = normRepo(repository);
    if (!cleanRepo) return;
    const prev = repoAccum.get(repoNodeId);
    const kbSet = prev?.kbIds ?? new Set<string>();
    for (const id of kbIds) {
      const clean = nonEmpty(id);
      if (clean) kbSet.add(clean);
    }
    if (!prev || hops < prev.hops) {
      repoAccum.set(repoNodeId, {
        nodeId: repoNodeId,
        repository: cleanRepo,
        hops,
        kbIds: kbSet,
      });
    }
  };

  const attachNodeRepos = (node: BusinessGraphNode, hops: number) => {
    if (node.kind === "repo" && node.repository) {
      recordRepo(
        node.id,
        node.repository,
        hops,
        readStringArray(node.metadata, "kbIds"),
      );
      return;
    }
    const seen = new Set<string>();
    for (const edge of graph.outgoing.get(node.id) ?? []) {
      const targetNode = graph.nodesById.get(edge.to);
      if (
        !targetNode ||
        targetNode.kind !== "repo" ||
        !targetNode.repository ||
        !nodeInKbScope(targetNode, allowedKbs)
      )
        continue;
      seen.add(targetNode.id);
      recordRepo(targetNode.id, targetNode.repository, hops, [
        node.kbId,
        ...readStringArray(targetNode.metadata, "kbIds"),
      ]);
    }
    for (const repo of readStringArray(node.metadata, "repositories")) {
      const repoId = makeNodeId("repo", normRepo(repo));
      if (seen.has(repoId)) continue;
      const repoNode = graph.nodesById.get(repoId);
      recordRepo(repoId, repo, hops, [
        node.kbId,
        ...readStringArray(repoNode?.metadata, "kbIds"),
      ]);
    }
  };

  const recordScenarioHit = (
    scenarioId: string,
    hops: number,
    edge?: BusinessGraphEdge,
    extraChains?: readonly string[],
  ) => {
    const prev = scenarioAccum.get(scenarioId);
    const chains = prev?.chains ?? new Set<string>();
    const viaEdges = prev?.viaEdges ?? new Set<BusinessEdgeType>();
    if (edge?.chainId) chains.add(edge.chainId);
    for (const chainId of extraChains ?? []) {
      const clean = nonEmpty(chainId);
      if (clean) chains.add(clean);
    }
    if (edge) viaEdges.add(edge.type);
    scenarioAccum.set(scenarioId, {
      hops: prev ? Math.min(prev.hops, hops) : hops,
      chains,
      viaEdges,
    });
  };

  const recordConsumerHit = (
    node: BusinessGraphNode,
    hops: number,
    edge: BusinessGraphEdge,
    traversal: "incoming" | "outgoing",
    currNode: BusinessGraphNode,
    topic?: string,
  ) => {
    const isMqConsumer =
      traversal === "incoming" &&
      edge.type === "consumes" &&
      currNode.kind === "event" &&
      (node.kind === "symbol" || node.kind === "page");
    const isReverseCaller =
      traversal === "incoming" &&
      edge.type === "calls" &&
      node.kind === "symbol" &&
      currNode.kind !== "repo" &&
      currNode.kind !== "event" &&
      currNode.kind !== "config_flag";
    if (!isMqConsumer && !isReverseCaller) return;
    const prev = consumerAccum.get(node.id);
    if (
      !prev ||
      hops < prev.hops ||
      (hops === prev.hops &&
        edge.type === "consumes" &&
        prev.viaEdge !== "consumes")
    ) {
      consumerAccum.set(node.id, {
        hops,
        viaEdge: edge.type,
        topic: topic ?? prev?.topic,
      });
    } else if (topic && !prev.topic) {
      prev.topic = topic;
    }
  };

  type QueueEntry = {
    nodeId: string;
    targetNodeId: string;
    hops: number;
    steps: ImpactTraversalStep[];
    viaConsumerBridge: boolean;
  };

  const queue: QueueEntry[] = [];
  for (const item of resolved) {
    const node = graph.nodesById.get(item.nodeId);
    if (!node) continue;
    visitedHops.set(item.nodeId, 0);
    attachNodeRepos(node, 0);
    if (item.matchedViaSource && node.kind === "scenario") {
      recordScenarioHit(node.id, 0, undefined, item.matchedChains);
    }
    queue.push({
      nodeId: item.nodeId,
      targetNodeId: item.nodeId,
      hops: 0,
      steps: [],
      viaConsumerBridge: false,
    });
  }

  for (let idx = 0; idx < queue.length; idx++) {
    const current = queue[idx]!;
    if (current.hops >= maxDepth) continue;
    const currNode = graph.nodesById.get(current.nodeId);
    if (!currNode) continue;
    if (currNode.kind === "repo" && !resolvedById.has(currNode.id)) continue;

    const candidates: Array<{
      nextId: string;
      edge: BusinessGraphEdge;
      topic?: string;
      nextBridge: boolean;
      traversal: "incoming" | "outgoing";
    }> = [];

    if (direction === "reverse" || direction === "both") {
      for (const edge of graph.incoming.get(currNode.id) ?? []) {
        const topic =
          currNode.kind === "event" &&
          (edge.type === "consumes" || edge.type === "publishes")
            ? currNode.label
            : undefined;
        candidates.push({
          nextId: edge.from,
          edge,
          topic,
          nextBridge: false,
          traversal: "incoming",
        });
      }
    }

    if (direction === "forward" || direction === "both") {
      for (const edge of graph.outgoing.get(currNode.id) ?? []) {
        candidates.push({
          nextId: edge.to,
          edge,
          nextBridge: false,
          traversal: "outgoing",
        });
      }
      if (currNode.kind === "event") {
        for (const edge of graph.incoming.get(currNode.id) ?? []) {
          if (edge.type !== "consumes") continue;
          candidates.push({
            nextId: edge.from,
            edge,
            topic: currNode.label,
            nextBridge: true,
            traversal: "incoming",
          });
        }
      }
      if (current.viaConsumerBridge) {
        for (const edge of graph.incoming.get(currNode.id) ?? []) {
          if (edge.type !== "calls" && edge.type !== "owns_scenario") continue;
          const owner = graph.nodesById.get(edge.from);
          if (!owner || (owner.kind !== "scenario" && owner.kind !== "domain"))
            continue;
          candidates.push({
            nextId: edge.from,
            edge,
            nextBridge: true,
            traversal: "incoming",
          });
        }
      }
    }

    for (const { nextId, edge, topic, nextBridge, traversal } of candidates) {
      const nextNode = graph.nodesById.get(nextId);
      if (!nextNode || !nodeInKbScope(nextNode, allowedKbs)) continue;
      if (
        current.steps.some(
          (step) => step.from === nextId || step.to === nextId,
        ) &&
        nextId !== currNode.id
      )
        continue;
      const nextHops = current.hops + 1;
      const step: ImpactTraversalStep = {
        from: edge.from,
        to: edge.to,
        edgeType: edge.type,
        ...(edge.chainId ? { chainId: edge.chainId } : {}),
        ...(edge.label ? { label: edge.label } : {}),
      };
      const nextSteps = [...current.steps, step];

      const targetHit = resolvedById.get(nextNode.id);
      if (
        nextNode.kind === "scenario" &&
        (!targetHit || targetHit.matchedViaSource)
      ) {
        recordScenarioHit(nextNode.id, nextHops, edge);
      }
      if (!targetHit || targetHit.matchedViaSource) {
        recordConsumerHit(nextNode, nextHops, edge, traversal, currNode, topic);
      }
      attachNodeRepos(nextNode, nextHops);

      const prevHops = visitedHops.get(nextId);
      if (prevHops === undefined) {
        visitedHops.set(nextId, nextHops);
        bestPaths.set(nextId, {
          targetNodeId: current.targetNodeId,
          impactedNodeId: nextId,
          hops: nextHops,
          steps: nextSteps,
        });
        queue.push({
          nodeId: nextId,
          targetNodeId: current.targetNodeId,
          hops: nextHops,
          steps: nextSteps,
          viaConsumerBridge: nextBridge,
        });
      }
    }
  }

  const impactedDomains: ImpactedDomain[] = [];
  const impactedScenarios: ImpactedScenario[] = [];
  const impactedSharedCapabilities: ImpactedSharedCapability[] = [];
  const impactedConsumers: ImpactedConsumer[] = [];
  const includedPathIds = new Set<string>();

  for (const [nodeId, hops] of visitedHops) {
    const node = graph.nodesById.get(nodeId);
    if (!node) continue;
    const targetInfo = resolvedById.get(nodeId);
    const includeSelf = !targetInfo || targetInfo.matchedViaSource;

    if (includeSelf && node.kind === "domain" && node.kbId && node.path) {
      impactedDomains.push({
        nodeId: node.id,
        kbId: node.kbId,
        ...(node.kbName ? { kbName: node.kbName } : {}),
        path: node.path,
        title: node.label,
        ...(node.owner ? { owner: node.owner } : {}),
        hops,
      });
      if (hops > 0) includedPathIds.add(node.id);
    }

    if (includeSelf && node.kind === "scenario" && node.kbId && node.path) {
      const accum = scenarioAccum.get(node.id);
      const domain =
        typeof node.metadata?.domain === "string"
          ? nonEmpty(node.metadata.domain)
          : undefined;
      const domainPath =
        typeof node.metadata?.domainPath === "string"
          ? nonEmpty(node.metadata.domainPath)
          : undefined;
      impactedScenarios.push({
        nodeId: node.id,
        kbId: node.kbId,
        ...(node.kbName ? { kbName: node.kbName } : {}),
        path: node.path,
        title: node.label,
        ...(domain ? { domain } : {}),
        ...(domainPath ? { domainPath } : {}),
        ...(node.owner ? { owner: node.owner } : {}),
        ...(node.state ? { state: node.state } : {}),
        hops: accum?.hops ?? hops,
        affectedChains: [...(accum?.chains ?? [])].sort((a, b) =>
          a.localeCompare(b),
        ),
        viaEdges: [...(accum?.viaEdges ?? [])].sort((a, b) =>
          a.localeCompare(b),
        ),
      });
      if (hops > 0) includedPathIds.add(node.id);
    }

    if (
      includeSelf &&
      node.kind === "shared_capability" &&
      node.kbId &&
      node.path
    ) {
      impactedSharedCapabilities.push({
        nodeId: node.id,
        kbId: node.kbId,
        ...(node.kbName ? { kbName: node.kbName } : {}),
        path: node.path,
        title: node.label,
        hops,
      });
      if (hops > 0) includedPathIds.add(node.id);
    }

    if (hops > 0 && node.kind === "repo") {
      includedPathIds.add(node.id);
    }
  }

  for (const [nodeId, info] of consumerAccum) {
    const node = graph.nodesById.get(nodeId);
    if (!node) continue;
    impactedConsumers.push({
      nodeId: node.id,
      ...(node.kbId ? { kbId: node.kbId } : {}),
      label: node.label,
      ...(node.path ? { path: node.path } : {}),
      ...(node.repository ? { repository: node.repository } : {}),
      ...(info.topic ? { topic: info.topic } : {}),
      hops: info.hops,
      kind: node.kind,
      viaEdge: info.viaEdge,
    });
    includedPathIds.add(node.id);
  }

  const impactedRepos: ImpactedRepo[] = [...repoAccum.values()]
    .map((entry) => ({
      nodeId: entry.nodeId,
      repository: entry.repository,
      kbIds: [...entry.kbIds].sort((a, b) => a.localeCompare(b)),
      hops: entry.hops,
    }))
    .sort(
      (a, b) => a.hops - b.hops || a.repository.localeCompare(b.repository),
    );

  impactedDomains.sort(
    (a, b) =>
      a.hops - b.hops ||
      a.kbId.localeCompare(b.kbId) ||
      a.path.localeCompare(b.path),
  );
  impactedScenarios.sort(
    (a, b) =>
      a.hops - b.hops ||
      a.kbId.localeCompare(b.kbId) ||
      a.path.localeCompare(b.path),
  );
  impactedSharedCapabilities.sort(
    (a, b) =>
      a.hops - b.hops ||
      a.kbId.localeCompare(b.kbId) ||
      a.path.localeCompare(b.path),
  );
  impactedConsumers.sort(
    (a, b) => a.hops - b.hops || a.nodeId.localeCompare(b.nodeId),
  );

  const traversalPaths: ImpactTraversalPath[] = [...includedPathIds]
    .flatMap((id) => {
      const entry = bestPaths.get(id);
      return entry ? [entry] : [];
    })
    .sort(
      (a, b) =>
        a.hops - b.hops ||
        a.targetNodeId.localeCompare(b.targetNodeId) ||
        a.impactedNodeId.localeCompare(b.impactedNodeId),
    );

  return {
    target,
    resolvedNodeIds,
    direction,
    impactedDomains,
    impactedScenarios,
    impactedRepos,
    impactedConsumers,
    impactedSharedCapabilities,
    traversalPaths,
  };
}
