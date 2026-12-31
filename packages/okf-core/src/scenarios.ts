import {
  DOMAIN_TAG,
  SCENARIO_KEY,
  SHARED_CAPABILITY_TAG,
  ScenarioDefinitionSchema,
  matchScenarioText,
  publicationState,
  scenarioTermScore,
  tokenizeOkfBm25,
  type BusinessDomain,
  type ContextPackRequest,
  type ContextPackResponse,
  type DataSource,
  type KbSearchTrust,
  type OkfPageSummary,
  type ScenarioClaimBindingReport,
  type ScenarioDefinition,
  type ScenarioEvidence,
  type ScenarioHydrationState,
  type ScenarioReport,
  type ScenarioReportChain,
  type ScenarioSharedRefReport,
  type ScenarioStep,
  type ScenarioSummary,
} from "@okf-kb/shared";

export function readScenario(fields: Record<string, unknown>) {
  if (!Object.hasOwn(fields, SCENARIO_KEY)) return;
  const def = ScenarioDefinitionSchema.safeParse(fields[SCENARIO_KEY]);
  return def.success ? def.data : null;
}

export type ScenarioPage = Pick<
  OkfPageSummary,
  | "path"
  | "title"
  | "type"
  | "tags"
  | "description"
  | "domainOwner"
  | "sources"
  | "versionHash"
  | "status"
  | "isStale"
  | "staleAfterMs"
  | "supersededBy"
  | "trustTier"
  | "aliases"
  | "scenario"
>;

export type CrossKbPageLookup = (
  kbId: string,
  pagePath: string,
) => ScenarioPage | undefined;

export const isBusinessDomain = (p: Pick<ScenarioPage, "type" | "tags">) =>
  p.type.toLowerCase() === "entity" && p.tags.includes(DOMAIN_TAG);

export const isSharedCapability = (p: Pick<ScenarioPage, "tags">) =>
  p.tags.includes(SHARED_CAPABILITY_TAG);

export function businessDomains(
  pages: readonly ScenarioPage[],
): BusinessDomain[] {
  return pages
    .filter(isBusinessDomain)
    .map((p) => ({
      path: p.path,
      title: p.title,
      owner: p.domainOwner,
      description: p.description,
      aliases: p.aliases ?? [],
      versionHash: p.versionHash,
      state: publicationState(p),
      trustTier: p.trustTier,
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export type SourceSnapshot = {
  canonical?: string;
  sourceId?: string;
  title: string;
  version?: string;
  revision?: string;
};

export function matchesRepository(uri: string, repository?: string) {
  if (!repository) return true;
  const prefix = repository.trim().replace(/\/+$/u, "");
  return (
    uri.startsWith(prefix + "@") ||
    (prefix.includes("@") && uri.startsWith(prefix + "/"))
  );
}

export const sourceKey = (resource: string) =>
  resource.replace(/#.*$/u, "").replace(/^\/(?=raw\/)/u, "");

export const SCENE_SOURCE_PREFIX = "scenario-input-";

export function canonicalEvidence(
  uri: string,
  lookup?: ReadonlyMap<string, SourceSnapshot>,
) {
  const external = lookup?.get(sourceKey(uri))?.canonical;
  return external
    ? external + (uri.includes("#") ? uri.slice(uri.indexOf("#")) : "")
    : uri;
}

const compareSourceTimestamp = (a?: string, b?: string) => {
  const pa = a ? Date.parse(a) : Number.NaN;
  const pb = b ? Date.parse(b) : Number.NaN;
  if (!Number.isNaN(pa) && !Number.isNaN(pb)) return pa - pb;
  if (!Number.isNaN(pa)) return 1;
  if (!Number.isNaN(pb)) return -1;
  return (a ?? "").localeCompare(b ?? "");
};

export function shouldPreferSource(
  candidate: Pick<DataSource, "status" | "updatedAt" | "createdAt">,
  current: Pick<DataSource, "status" | "updatedAt" | "createdAt">,
): boolean {
  const candReady = candidate.status === "ready";
  const curReady = current.status === "ready";
  if (candReady !== curReady) return candReady;
  const updatedCmp = compareSourceTimestamp(
    candidate.updatedAt,
    current.updatedAt,
  );
  if (updatedCmp !== 0) return updatedCmp > 0;
  return compareSourceTimestamp(candidate.createdAt, current.createdAt) > 0;
}

const gitSourceRepoKey = (s: DataSource) => {
  const raw =
    s.uri?.trim() ||
    (typeof s.config.repoUrl === "string" ? s.config.repoUrl.trim() : "") ||
    (typeof s.config.repoPath === "string" ? s.config.repoPath.trim() : "") ||
    s.name.trim();
  return raw.replace(/\/+$/u, "");
};

export function snapshotSources(sources: readonly DataSource[]) {
  const byKey = new Map<string, SourceSnapshot>();
  const selectedByKey = new Map<string, DataSource>();
  const repoEntries = new Map<
    string,
    { source: DataSource; repoKey: string; ambiguous: boolean }
  >();
  const legacyAliases: Array<[string, SourceSnapshot]> = [];
  for (const s of sources) {
    const revision = s.metadata.sourceVersion ?? s.metadata.commitSha;
    const current: SourceSnapshot = {
      title: s.name,
      sourceId: s.id,
      version: s.status === "ready" ? s.contentHash : undefined,
      revision: typeof revision === "string" && revision ? revision : undefined,
    };
    if (typeof s.metadata.externalUri === "string")
      current.canonical = sourceKey(s.metadata.externalUri);
    byKey.set("doc://" + s.id, current);
    const uri =
      typeof s.metadata.externalUri === "string"
        ? s.metadata.externalUri
        : s.uri;
    if (
      uri &&
      (s.type !== "git" || typeof s.metadata.externalUri === "string")
    ) {
      const k = sourceKey(uri);
      const existing = selectedByKey.get(k);
      if (!existing || shouldPreferSource(s, existing)) {
        selectedByKey.set(k, s);
        byKey.set(k, current);
      }
    }
    if (Array.isArray(s.metadata.legacyExternalUris)) {
      const perSource = new Set<string>();
      for (const raw of s.metadata.legacyExternalUris) {
        if (typeof raw !== "string") continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        perSource.add(sourceKey(trimmed));
      }
      for (const alias of perSource) legacyAliases.push([alias, current]);
    }
    if (s.type === "git" && Array.isArray(s.metadata.files)) {
      const repoKey = gitSourceRepoKey(s);
      for (const file of s.metadata.files) {
        if (typeof file !== "string") continue;
        const k = "repo://" + file;
        const prev = repoEntries.get(k);
        if (!prev) {
          const existing = selectedByKey.get(k);
          if (!existing || shouldPreferSource(s, existing)) {
            repoEntries.set(k, { source: s, repoKey, ambiguous: false });
            selectedByKey.set(k, s);
            byKey.set(k, current);
          }
        } else if (prev.source.status !== "ready" && s.status === "ready") {
          repoEntries.set(k, { source: s, repoKey, ambiguous: false });
          selectedByKey.set(k, s);
          byKey.set(k, current);
        } else if (prev.source.status === "ready" && s.status !== "ready") {
          continue;
        } else if (prev.repoKey === repoKey) {
          if (shouldPreferSource(s, prev.source)) {
            prev.source = s;
            selectedByKey.set(k, s);
            if (!prev.ambiguous) byKey.set(k, current);
          }
        } else {
          prev.ambiguous = true;
          byKey.set(k, { title: "多个仓库存在同名文件，请指定来源" });
        }
      }
    }
  }
  const aliasCounts = new Map<string, number>();
  for (const [alias] of legacyAliases) {
    aliasCounts.set(alias, (aliasCounts.get(alias) ?? 0) + 1);
  }
  for (const [alias, snap] of legacyAliases) {
    if (!byKey.has(alias) && aliasCounts.get(alias) === 1) {
      byKey.set(alias, snap);
    }
  }
  return byKey;
}

function scenarioTargetRefs(kbId: string, page: ScenarioPage) {
  const def = page.scenario;
  if (!def) return [];
  return [
    ...def.steps.map((s) => ({ kbId: s.refKbId ?? kbId, page: s.page })),
    ...(def.chains ?? []).flatMap((c) =>
      c.steps.map((s) => ({ kbId: s.refKbId ?? kbId, page: s.page })),
    ),
    ...(def.sharedDependencies ?? []).map((d) => ({
      kbId: d.kbId ?? kbId,
      page: d.page,
    })),
  ];
}

export function hasScenarioCycle(
  kbId: string,
  originPath: string,
  targets: ReadonlyArray<{ kbId?: string; page: string }>,
  lookup: (targetKbId: string, targetPath: string) => ScenarioPage | undefined,
) {
  const originKey = `${kbId}\0${originPath}`;
  const stack = new Set<string>([originKey]);
  const safe = new Set<string>();
  const dfs = (curKbId: string, curPath: string): boolean => {
    const curKey = `${curKbId}\0${curPath}`;
    if (stack.has(curKey)) return true;
    if (safe.has(curKey)) return false;
    const target = lookup(curKbId, curPath);
    if (!target?.scenario) {
      safe.add(curKey);
      return false;
    }
    stack.add(curKey);
    for (const next of scenarioTargetRefs(curKbId, target)) {
      if (dfs(next.kbId, next.page)) return true;
    }
    stack.delete(curKey);
    safe.add(curKey);
    return false;
  };
  return targets.some((t) => dfs(t.kbId ?? kbId, t.page));
}

const REPO_URI_RE = /^((?:[a-z][a-z0-9+.-]*:\/\/|\/)[^@]+)@[^/]+\/(.+)$/iu;

function resolveClaimSnapshot(
  resource: string,
  byPath: ReadonlyMap<string, ScenarioPage>,
  sources: ReadonlyMap<string, SourceSnapshot> | undefined,
  baselines: ScenarioDefinition["repoBaselines"],
): SourceSnapshot | undefined {
  const canonical = canonicalEvidence(resource, sources);
  const key = sourceKey(canonical);
  const rawKey = sourceKey(resource);
  const pageRef = byPath.get(key) ?? byPath.get(rawKey);
  if (pageRef) return { title: pageRef.title, version: pageRef.versionHash };
  const direct = sources?.get(key) ?? sources?.get(rawKey);
  if (direct) return direct;
  if (!sources) return undefined;
  const repoMatch = REPO_URI_RE.exec(key) ?? REPO_URI_RE.exec(rawKey);
  if (repoMatch) {
    const [, repoUrl, filePath] = repoMatch;
    if (repoUrl) {
      const byRepoUrl = sources.get(repoUrl.replace(/\/+$/u, ""));
      if (byRepoUrl) return byRepoUrl;
      const baseline = baselines?.find(
        (b) => b.sourceId && matchesRepository(key, b.repository),
      );
      if (baseline?.sourceId) {
        const byBaseline = sources.get("doc://" + baseline.sourceId);
        if (byBaseline) return byBaseline;
      }
    }
    if (filePath) return sources.get("repo://" + filePath);
  }
  return undefined;
}

export function inspectScenarios(
  kbId: string,
  pages: readonly ScenarioPage[],
  outdated: ReadonlySet<string> = new Set(),
  sources?: ReadonlyMap<string, SourceSnapshot>,
  crossKbLookup?: CrossKbPageLookup,
) {
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const lookupPage = (targetKbId: string, targetPath: string) =>
    targetKbId === kbId
      ? byPath.get(targetPath)
      : crossKbLookup?.(targetKbId, targetPath);
  const stateOf = (
    ref: ScenarioPage | undefined,
    version: string | undefined,
    targetKbId: string,
    opts: { isDomain?: boolean; originPath?: string } = {},
  ): ScenarioStep["state"] => {
    if (!ref || (opts.isDomain && !isBusinessDomain(ref))) return "missing";
    if (!opts.isDomain && isBusinessDomain(ref)) return "nested";
    if (
      !opts.isDomain &&
      opts.originPath &&
      hasScenarioCycle(
        kbId,
        opts.originPath,
        [{ kbId: targetKbId, page: ref.path }],
        lookupPage,
      )
    )
      return "cycle";
    const pub = publicationState(ref);
    return pub !== "current"
      ? pub
      : targetKbId === kbId && outdated.has(ref.path)
        ? "drift"
        : !version
          ? "pending"
          : ref.versionHash !== version
            ? "changed"
            : "current";
  };
  return pages.flatMap((page): ScenarioReport[] => {
    const info = page.scenario;
    if (!info) return [];
    const domain = byPath.get(info.domain);
    const domainState = stateOf(domain, info.domainVersion, kbId, {
      isDomain: true,
    });
    const resolveStep = (
      step: ScenarioDefinition["steps"][number],
    ): ScenarioStep => {
      const targetKbId = step.refKbId ?? kbId;
      const ref = lookupPage(targetKbId, step.page);
      return {
        ...step,
        title: ref?.title,
        trustTier: ref?.trustTier,
        currentVersion: ref?.versionHash,
        state: stateOf(ref, step.version, targetKbId, {
          originPath: page.path,
        }),
      };
    };
    const steps = info.steps.map(resolveStep);
    const chains: ScenarioReportChain[] | undefined = info.chains
      ? info.chains.map((chain) => ({
          ...chain,
          steps: chain.steps.map(resolveStep),
        }))
      : undefined;
    let sharedHasCycle = false;
    const sharedDependencies: ScenarioSharedRefReport[] | undefined =
      info.sharedDependencies
        ? info.sharedDependencies.map((dep): ScenarioSharedRefReport => {
            const targetKbId = dep.kbId ?? kbId;
            const ref = lookupPage(targetKbId, dep.page);
            let state: ScenarioHydrationState;
            if (!ref || isBusinessDomain(ref)) {
              state = "missing";
            } else if (
              hasScenarioCycle(
                kbId,
                page.path,
                [{ kbId: targetKbId, page: dep.page }],
                lookupPage,
              )
            ) {
              sharedHasCycle = true;
              state = "unconfirmed";
            } else {
              const pub = publicationState(ref);
              if (pub !== "current") state = "unconfirmed";
              else if (targetKbId === kbId && outdated.has(ref.path))
                state = "changed";
              else if (!dep.version) state = "unconfirmed";
              else if (ref.versionHash !== dep.version) state = "changed";
              else state = "confirmed";
            }
            return {
              ...dep,
              ...(ref?.title ? { title: ref.title } : {}),
              ...(ref?.versionHash ? { currentVersion: ref.versionHash } : {}),
              ...(ref?.trustTier ? { trustTier: ref.trustTier } : {}),
              state,
            };
          })
        : undefined;
    const claimBindings: ScenarioClaimBindingReport[] | undefined =
      info.claimBindings
        ? info.claimBindings.map((binding): ScenarioClaimBindingReport => {
            const key = sourceKey(canonicalEvidence(binding.resource, sources));
            const found = resolveClaimSnapshot(
              binding.resource,
              byPath,
              sources,
              info.repoBaselines,
            );
            let state: ScenarioHydrationState;
            if (found?.version) {
              if (binding.version) {
                state =
                  binding.version === found.version &&
                  (!binding.revision ||
                    !found.revision ||
                    binding.revision === found.revision)
                    ? "confirmed"
                    : "changed";
              } else if (binding.revision && found.revision) {
                state =
                  binding.revision === found.revision ? "confirmed" : "changed";
              } else {
                state = "unconfirmed";
              }
            } else if (found?.revision) {
              state = binding.revision
                ? binding.revision === found.revision
                  ? "confirmed"
                  : "changed"
                : "unconfirmed";
            } else if (!sources && !key.startsWith("raw/")) {
              state = "unconfirmed";
            } else if (
              binding.version ||
              binding.revision ||
              key.startsWith("doc://") ||
              key.startsWith("raw/") ||
              key.startsWith("repo://")
            ) {
              state = "missing";
            } else {
              state = "unconfirmed";
            }
            return {
              ...binding,
              ...(found?.version ? { currentVersion: found.version } : {}),
              ...(found?.revision ? { currentRevision: found.revision } : {}),
              state,
            };
          })
        : undefined;
    const references = [
      ...new Set([
        page.path,
        ...info.steps
          .filter((s) => !s.refKbId || s.refKbId === kbId)
          .map((s) => s.page),
        ...(info.chains ?? []).flatMap((c) =>
          c.steps
            .filter((s) => !s.refKbId || s.refKbId === kbId)
            .map((s) => s.page),
        ),
      ]),
    ];
    const pins = new Map(
      info.inputs?.map((pin) => [sourceKey(pin.resource), pin]),
    );
    const refs = new Map<
      string,
      {
        page: string;
        resource: string;
        citations: { page: string; resource: string }[];
      }
    >();
    for (const path of references) {
      for (const ref of byPath.get(path)?.sources ?? []) {
        if (path === page.path && ref.id?.startsWith(SCENE_SOURCE_PREFIX))
          continue;
        const resource = canonicalEvidence(ref.resource, sources);
        const key = sourceKey(resource);
        const group = refs.get(key) ?? { page: path, resource, citations: [] };
        if (
          !group.citations.some(
            (c) => c.page === path && c.resource === resource,
          )
        )
          group.citations.push({ page: path, resource });
        if (resource.includes("#") && !group.resource.includes("#"))
          group.resource = resource;
        refs.set(key, group);
      }
    }
    const evidence = Array.from(
      refs,
      ([id, { page: path, resource, citations }]): ScenarioEvidence => {
        const prior = pins.get(id);
        const raw = id.startsWith("raw/") ? byPath.get(id) : undefined;
        const found: SourceSnapshot | undefined = raw
          ? { title: raw.title, version: raw.versionHash }
          : sources?.get(id);
        const state = found?.version
          ? !prior
            ? "pending"
            : found.version === prior.version
              ? "current"
              : "changed"
          : !sources && !id.startsWith("raw/")
            ? "offline"
            : prior || found || id.startsWith("doc://") || id.startsWith("raw/")
              ? "missing"
              : "unlinked";
        return {
          page: path,
          resource,
          citations,
          state,
          title: found?.title,
          sourceId: found?.sourceId,
          version: prior?.version,
          revision: prior?.revision,
          currentVersion: found?.version,
          currentRevision: found?.revision,
        };
      },
    );
    const reasons: ScenarioReport["reasons"] = [];
    const pub = publicationState(page);
    if (pub === "expired") reasons.push("expired");
    if (page.trustTier !== "human-reviewed") reasons.push("unverified");
    if (outdated.has(page.path)) reasons.push("drift");
    if (info.questions.length) reasons.push("questions");
    if (
      evidence.some((e) =>
        ["changed", "missing", "pending"].includes(e.state),
      ) ||
      claimBindings?.some(
        (c) =>
          c.state === "changed" ||
          c.state === "missing" ||
          (c.state === "unconfirmed" && Boolean(c.currentVersion)),
      )
    )
      reasons.push("source");
    if (domainState !== "current") reasons.push("domain");
    const allSteps = [...steps, ...(chains?.flatMap((c) => c.steps) ?? [])];
    if (allSteps.some((s) => s.state !== "current")) reasons.push("dependency");
    if (
      sharedHasCycle ||
      sharedDependencies?.some((d) => d.state !== "confirmed") ||
      allSteps.some(
        (s) => s.refKind === "shared_capability" && s.state !== "current",
      )
    )
      reasons.push("shared");
    return [
      {
        kbId,
        path: page.path,
        title: page.title,
        aliases: page.aliases ?? [],
        versionHash: page.versionHash,
        domain: domain?.title ?? info.domain,
        domainPath: info.domain,
        domainState,
        domainVersion: info.domainVersion,
        currentDomainVersion: domain?.versionHash,
        domainTrust: domain?.trustTier,
        research: info.research,
        evidence,
        owner: info.owner,
        baseline: info.baseline,
        steps,
        ...(chains !== undefined ? { chains } : {}),
        ...(info.controls !== undefined ? { controls: info.controls } : {}),
        ...(claimBindings !== undefined ? { claimBindings } : {}),
        ...(sharedDependencies !== undefined ? { sharedDependencies } : {}),
        ...(info.repoBaselines !== undefined
          ? { repoBaselines: info.repoBaselines }
          : {}),
        questions: info.questions,
        reasons,
        state:
          pub === "draft" || pub === "historical"
            ? pub
            : reasons.length
              ? "review"
              : "ready",
      },
    ];
  });
}

export function staleScenes(
  pages: readonly Pick<ScenarioPage, "path" | "scenario">[],
  reports: readonly ScenarioReport[],
) {
  return new Set([
    ...pages.filter((p) => p.scenario === null).map((p) => p.path),
    ...reports.filter((r) => r.state === "review").map((r) => r.path),
  ]);
}

export function scenarioEligible(
  report: ScenarioReport,
  trust: KbSearchTrust = "all",
) {
  return (
    trust === "all" ||
    (report.state === "ready" &&
      (trust !== "reviewed" ||
        (report.evidence.every((e) => e.state !== "unlinked") &&
          report.domainTrust === "human-reviewed" &&
          report.steps.every((step) => step.trustTier === "human-reviewed") &&
          (report.chains ?? []).every((chain) =>
            chain.steps.every((step) => step.trustTier === "human-reviewed"),
          ) &&
          (report.sharedDependencies ?? []).every(
            (dep) => dep.trustTier === "human-reviewed",
          ))))
  );
}

const normKey = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const matchesField = (q: string, candidate: string) => {
  if (!q || !candidate) return false;
  if (candidate === q) return true;
  return (
    candidate.length >= 2 && (q.includes(candidate) || candidate.includes(q))
  );
};

export function routeScenarios(
  reports: readonly ScenarioReport[],
  input: Pick<
    ContextPackRequest,
    "query" | "scenario" | "scenariosOnly" | "trust" | "chain" | "environment"
  >,
  files: ReadonlySet<string>,
  hasFiles: boolean,
) {
  const eligible = reports.filter((r) => scenarioEligible(r, input.trust));
  if (input.scenario) return eligible.filter((r) => r.path === input.scenario);
  const query = input.query ?? "";
  const q = normKey(query);
  const chainFilter = input.chain?.trim().toLowerCase();
  const terms = [...new Set(tokenizeOkfBm25(query))];
  const matches = matchScenarioText(eligible, query);
  return eligible
    .flatMap((r) => {
      const directFileMatch =
        files.has(r.kbId + "/" + r.path) ||
        r.steps.some((s) => files.has((s.refKbId ?? r.kbId) + "/" + s.page)) ||
        (r.chains ?? []).some((c) =>
          c.steps.some((s) => files.has((s.refKbId ?? r.kbId) + "/" + s.page)),
        );
      const sharedFileMatch = (r.sharedDependencies ?? []).some((d) =>
        files.has((d.kbId ?? r.kbId) + "/" + d.page),
      );
      const chainDirectMatch = (r.chains ?? []).some((c) => {
        if (
          chainFilter &&
          (c.id.toLowerCase() === chainFilter ||
            c.entry.toLowerCase() === chainFilter ||
            c.name.toLowerCase() === chainFilter)
        )
          return true;
        return [
          c.id,
          c.name,
          c.entry,
          c.condition ?? "",
          ...c.steps.flatMap((s) => [
            s.action,
            s.symbol ?? "",
            s.when ?? "",
            s.title ?? "",
          ]),
        ]
          .map(normKey)
          .some((field) => matchesField(q, field));
      });
      const controlDirectMatch = (r.controls ?? []).some((ctrl) =>
        [ctrl.key, ctrl.condition, ctrl.id]
          .map(normKey)
          .some((field) => matchesField(q, field)),
      );
      const sharedFields = (r.sharedDependencies ?? []).flatMap((d) => [
        d.role,
        d.title ?? "",
        d.page,
        d.id,
      ]);
      const sharedKeyFields = sharedFields.map(normKey);
      const sharedDirectMatch = sharedKeyFields.some((field) =>
        matchesField(q, field),
      );
      const sharedTermMatch =
        !sharedDirectMatch &&
        sharedKeyFields.length > 0 &&
        terms.length >= 2 &&
        scenarioTermScore(terms, sharedKeyFields.join(" "), "") > 0;
      const extendedFields = [
        ...(r.chains ?? []).flatMap((c) => [c.id, c.name, c.entry]),
        ...(r.controls ?? []).map((ctrl) => ctrl.key),
      ].map(normKey);
      const extendedDetails = [
        ...(r.chains ?? []).flatMap((c) => [
          c.condition ?? "",
          ...c.steps.flatMap((s) => [s.action, s.symbol ?? "", s.when ?? ""]),
        ]),
        ...(r.controls ?? []).map((ctrl) => ctrl.condition),
      ].map(normKey);
      const extendedTermMatch =
        !chainDirectMatch &&
        !controlDirectMatch &&
        extendedFields.length > 0 &&
        terms.length >= 2 &&
        scenarioTermScore(
          terms,
          extendedFields.join(" "),
          extendedDetails.join(" "),
        ) > 0;
      const matchedViaShared =
        sharedFileMatch || sharedDirectMatch || sharedTermMatch;
      const match = matches.get(r);
      const ranks: number[] = [];
      if (match === 0) ranks.push(0);
      if (directFileMatch) ranks.push(1);
      if (sharedFileMatch) ranks.push(2);
      if (match !== undefined) ranks.push(match + 1);
      if (chainDirectMatch || controlDirectMatch) ranks.push(3);
      if (sharedDirectMatch) ranks.push(3);
      if (extendedTermMatch || sharedTermMatch) ranks.push(4);
      if (
        !ranks.length &&
        input.scenariosOnly &&
        !query.trim() &&
        !chainFilter &&
        !hasFiles
      )
        ranks.push(5);
      if (!ranks.length) return [];
      const rank = Math.min(...ranks);
      const report =
        matchedViaShared && !r.reasons.includes("shared")
          ? { ...r, reasons: [...r.reasons, "shared" as const] }
          : r;
      return [{ r: report, rank }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.r.state === "ready") - Number(a.r.state === "ready") ||
        a.r.domain.localeCompare(b.r.domain) ||
        a.r.path.localeCompare(b.r.path) ||
        a.r.kbId.localeCompare(b.r.kbId),
    )
    .map((x) => x.r);
}

export function scenarioIndex(
  reports: readonly ScenarioReport[],
  maxTokens: number,
  estimate: (s: string) => number,
): ContextPackResponse {
  let packedMarkdown = "";
  const scenarios: ScenarioSummary[] = [];
  for (const {
    path,
    title,
    kbId,
    domain,
    domainPath,
    owner,
    aliases,
    versionHash,
    state,
    reasons,
  } of reports) {
    const r = {
      path,
      title,
      kbId,
      domain,
      domainPath,
      owner,
      aliases,
      versionHash,
      state,
      reasons,
    };
    const line = `- [${r.state}] ${r.domain} / ${r.title} · ${r.owner} · ${r.kbId} · ${r.path}${r.aliases.length ? " · " + r.aliases.join(" / ") : ""}`;
    const next = packedMarkdown ? packedMarkdown + "\n" + line : line;
    if (estimate(next) > maxTokens) break;
    packedMarkdown = next;
    scenarios.push(r);
  }
  const truncated = scenarios.length < reports.length;
  return {
    scenarios,
    packedMarkdown,
    budget: { maxTokens, usedTokens: estimate(packedMarkdown), truncated },
    matchedPages: [],
    neighborPages: [],
    citations: [],
    warnings: !reports.length
      ? [
          "No matching scenario in the selected scope. Report the coverage gap or check the source.",
        ]
      : truncated
        ? ["Scenario list truncated. Narrow the query or increase maxTokens."]
        : [],
  };
}

function controlAppliesToEnvironment(
  environments: readonly string[],
  targetEnv?: string,
) {
  if (!targetEnv) return undefined;
  if (!environments.length) return true;
  const target = targetEnv.trim().toLowerCase();
  return environments.some((env) => {
    const v = env.trim().toLowerCase();
    return v === "*" || v === "all" || v === target;
  });
}

function formatStepLine(s: ScenarioStep, index: number) {
  const target = s.refKbId ? `${s.refKbId}:${s.page}` : s.page;
  const dir = s.direction ? ` [${s.direction}]` : "";
  return `${index + 1}. ${s.action}${s.when ? " (" + s.when + ")" : ""}${dir} → ${target} [${s.state}]`;
}

export function scenarioGuide(
  r: ScenarioReport,
  opts?: { chain?: string; environment?: string },
) {
  const warnings =
    r.state === "ready"
      ? []
      : [
          `[scenario:${r.state}] ${r.path} · ${r.owner} · ${r.reasons.join(", ")}. Verify against current sources before relying on this route.`,
          ...r.questions.map((q) => "[unresolved] " + q),
          ...r.steps
            .filter((s) => s.state !== "current")
            .map((s) => `[${s.state}] ${s.action}: ${s.page}`),
          ...(r.chains ?? []).flatMap((c) =>
            c.steps
              .filter(
                (s) =>
                  s.state !== "current" &&
                  !r.steps.some(
                    (top) => top.page === s.page && top.state === s.state,
                  ),
              )
              .map((s) => `[${s.state}] (${c.id}) ${s.action}: ${s.page}`),
          ),
          ...(r.sharedDependencies ?? [])
            .filter((d) => d.state !== "confirmed")
            .map(
              (d) =>
                `[shared:${d.state}] ${d.role}: ${d.kbId ? d.kbId + ":" : ""}${d.page}`,
            ),
          ...(r.claimBindings ?? [])
            .filter((c) => c.state === "changed" || c.state === "missing")
            .map((c) => `[claim:${c.state}] ${c.statement} (${c.resource})`),
        ];
  for (const e of r.evidence)
    if (e.state !== "current")
      warnings.push(
        `[${e.state}] ${e.resource} · check the original source before assuming it is current.`,
      );
  const requestedChain = opts?.chain?.trim();
  const chains = r.chains ?? [];
  const activeChain = requestedChain
    ? chains.find((c) => {
        const needle = requestedChain.toLowerCase();
        return (
          c.id === requestedChain ||
          c.entry === requestedChain ||
          c.id.toLowerCase() === needle ||
          c.entry.toLowerCase() === needle ||
          c.name.toLowerCase() === needle
        );
      })
    : undefined;
  if (requestedChain && chains.length && !activeChain)
    warnings.push(
      `[chain:missing] Requested chain "${requestedChain}" was not found in ${r.path}. Available chains: ${chains.map((c) => c.id).join(", ")}.`,
    );
  const lines: string[] = [
    `## ${r.domain} / ${r.title} · ${r.owner} [${r.state}]`,
  ];
  if (activeChain) {
    lines.push(
      `### Active Chain: ${activeChain.name} (${activeChain.id} · ${activeChain.kind})`,
      `- Entry: ${activeChain.entry}`,
      ...(activeChain.condition
        ? [`- Condition: ${activeChain.condition}`]
        : []),
      ...(activeChain.controlIds?.length
        ? [`- Controls: ${activeChain.controlIds.join(", ")}`]
        : []),
      ...(activeChain.steps.length ? activeChain.steps : r.steps).map(
        formatStepLine,
      ),
      ...(activeChain.branches ?? []).map(
        (b) =>
          `- Branch → ${b.targetChainId}: ${b.condition}${b.rationale ? " (" + b.rationale + ")" : ""}`,
      ),
    );
    const excluded = chains.filter((c) => c.id !== activeChain.id);
    if (excluded.length) {
      lines.push("### Excluded Chains");
      for (const ex of excluded) {
        const branch = activeChain.branches?.find(
          (b) => b.targetChainId === ex.id,
        );
        const reason =
          branch?.rationale ??
          branch?.condition ??
          ex.condition ??
          `Not selected while active chain is ${activeChain.id}`;
        lines.push(
          `- ${ex.name} (${ex.id} · ${ex.kind} · entry: ${ex.entry}) — excluded: ${reason}`,
        );
      }
    }
  } else {
    lines.push(...r.steps.map(formatStepLine));
    if (chains.length) {
      lines.push("### Chains");
      for (const chain of chains) {
        lines.push(
          `- ${chain.name} (${chain.id} · ${chain.kind}) · entry: ${chain.entry}${chain.condition ? " · when: " + chain.condition : ""}`,
        );
        for (const [idx, step] of chain.steps.entries())
          lines.push("  " + formatStepLine(step, idx));
        for (const branch of chain.branches ?? [])
          lines.push(
            `  - Branch → ${branch.targetChainId}: ${branch.condition}${branch.rationale ? " (" + branch.rationale + ")" : ""}`,
          );
      }
    }
  }
  if (r.controls?.length) {
    lines.push(
      `### Runtime Controls${opts?.environment ? " (environment: " + opts.environment + ")" : ""}`,
    );
    for (const ctrl of r.controls) {
      const applies = controlAppliesToEnvironment(
        ctrl.environments,
        opts?.environment,
      );
      const envTag =
        applies === true
          ? `[ACTIVE:${opts?.environment}] `
          : applies === false
            ? `[INACTIVE:${opts?.environment}] `
            : "";
      lines.push(
        `- ${envTag}${ctrl.key} (${ctrl.kind} · env: ${ctrl.environments.join(", ") || "all"}): ${ctrl.condition}${ctrl.defaultValue !== undefined ? " · default=" + ctrl.defaultValue : ""}${ctrl.resource ? " ← " + ctrl.resource : ""}`,
      );
    }
  }
  if (r.sharedDependencies?.length) {
    lines.push("### Shared Dependencies");
    for (const dep of r.sharedDependencies) {
      const target = dep.kbId ? `${dep.kbId}:${dep.page}` : dep.page;
      lines.push(
        `- [${dep.kind}:${dep.state}] ${dep.role} → ${target}${dep.title ? " (" + dep.title + ")" : ""}${dep.chainId ? " · chain=" + dep.chainId : ""}`,
      );
    }
  }
  if (r.repoBaselines?.length) {
    lines.push("### Repo Baselines");
    for (const b of r.repoBaselines) {
      lines.push(
        `- ${b.repository}${b.branch ? "@" + b.branch : ""} · ${b.commitSha}${b.environment ? " · env=" + b.environment : ""}${b.configUnit ? " · unit=" + b.configUnit : ""}`,
      );
    }
  }
  lines.push(
    ...r.evidence.map(
      (e) =>
        `- ${e.page} ← ${e.resource} (${e.currentRevision ?? e.revision ?? e.currentVersion ?? e.version ?? "unknown"}, ${e.state})`,
    ),
  );
  return { guide: lines.join("\n"), warnings };
}
