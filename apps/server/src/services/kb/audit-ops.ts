import * as okf from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { buildPaginationMeta } from "../../lib/pagination.js";
import { workspaceSystemPrincipal } from "../auth.js";
import { errorMessage, notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import {
  compileScenario,
  escalateBlockingGaps,
  hasUncommittedGitChange,
  loadKbRepoFiles,
  loadWorkspaceKbPages,
  readGitFileAtCommit,
  renderReferences,
  saveBusinessPage,
  type LoadedRepoFile,
  type LoadedRepoMeta,
} from "./scenario-ops.js";
import * as u from "./text-utils.js";
import type { AuthActor } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const REPO_SHA_URI_RE =
  /^[a-z][a-z0-9+.-]*:\/\/[^@]+@([0-9a-f]{7,64})\/(.+)$/iu;
const activeAuditKbs = new Set<string>();

function normalizeFileTail(raw: string) {
  const noHash = raw.split("#", 1)[0] ?? raw;
  const stripped = noHash
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^@]+@[^/]+\//iu, "")
    .replace(/^repo:\/\//iu, "")
    .replace(/^\/+/u, "")
    .replaceAll("\\", "/");
  return stripped.toLowerCase();
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function lookupJsonValue(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return undefined;
  if (!Array.isArray(obj)) {
    const rec = obj as Record<string, unknown>;
    if (Object.hasOwn(rec, key)) return rec[key];
    if (key.includes(".")) {
      const parts = key.split(".");
      let cur: unknown = rec;
      for (const part of parts) {
        if (typeof cur !== "object" || cur === null || Array.isArray(cur)) {
          cur = undefined;
          break;
        }
        cur = (cur as Record<string, unknown>)[part];
      }
      if (cur !== undefined) return cur;
    }
    for (const v of Object.values(rec)) {
      const hit = lookupJsonValue(v, key);
      if (hit !== undefined) return hit;
    }
  } else {
    for (const item of obj) {
      const hit = lookupJsonValue(item, key);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

function extractLiveConfigControlValue(
  filePath: string,
  text: string,
  key: string,
): string | undefined {
  const trimmed = text.trim();
  if (filePath.toLowerCase().endsWith(".json") || trimmed.startsWith("{")) {
    const parsed = (() => {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return undefined;
      }
    })();
    if (parsed !== undefined) {
      const val = lookupJsonValue(parsed, key);
      if (val !== undefined) {
        if (
          typeof val === "string" ||
          typeof val === "number" ||
          typeof val === "boolean"
        )
          return String(val);
        if (typeof val === "object" && val !== null && !Array.isArray(val)) {
          const rec = val as Record<string, unknown>;
          for (const field of ["enabled", "value", "active", "default"]) {
            if (
              typeof rec[field] === "boolean" ||
              typeof rec[field] === "string" ||
              typeof rec[field] === "number"
            )
              return String(rec[field]);
          }
          return JSON.stringify(val);
        }
      }
    }
  }
  const re = new RegExp(
    `^\\s*["']?${escapeRe(key)}["']?\\s*[:=]\\s*([^\\n#]+)`,
    "mu",
  );
  const m = re.exec(text);
  if (m?.[1])
    return m[1]
      .trim()
      .replace(/,\s*$/u, "")
      .replace(/^["']|["']$/gu, "");
  return undefined;
}

function sameBaselineRepoUrl(
  base: Pick<S.ScenarioRepoBaseline, "repository">,
  repo: { repository: string },
) {
  const a = base.repository.trim().replace(/\/+$/u, "");
  const b = repo.repository.trim().replace(/\/+$/u, "");
  return Boolean(a && b && (a === b || okf.matchesRepository(b, a)));
}

function matchesBaselineRepo(
  base: S.ScenarioRepoBaseline,
  repo: { sourceId?: string; repository: string; branch?: string },
) {
  const baseBranch = base.branch?.trim();
  const repoBranch = repo.branch?.trim();
  if (baseBranch && repoBranch && baseBranch !== repoBranch) return false;
  if (base.sourceId && repo.sourceId && base.sourceId === repo.sourceId)
    return true;
  return sameBaselineRepoUrl(base, repo);
}

function findLiveRepoForBaseline(
  repos: readonly LoadedRepoMeta[],
  base: S.ScenarioRepoBaseline,
) {
  const baseBranch = base.branch?.trim();
  if (base.sourceId) {
    const exact = repos.find(
      (r) =>
        Boolean(r.sourceId) &&
        r.sourceId === base.sourceId &&
        (!baseBranch || !r.branch?.trim() || r.branch.trim() === baseBranch),
    );
    if (exact) return exact;
  }
  if (baseBranch) {
    const exactBranch = repos.find(
      (r) => r.branch?.trim() === baseBranch && sameBaselineRepoUrl(base, r),
    );
    if (exactBranch) return exactBranch;
  }
  return repos.find((r) => matchesBaselineRepo(base, r));
}

async function detectControlFileChange(
  ctrl: S.ScenarioRuntimeControl,
  file: LoadedRepoFile,
  report: S.ScenarioReport,
  scenarioDef: S.ScenarioDefinition,
  verifiedAtMs: number | undefined,
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
): Promise<string | null> {
  const fileTail = normalizeFileTail(file.path);
  const fileResKey = okf.sourceKey(file.resourceUri);

  if (file.repoRoot) {
    const matchedBaseline = (report.repoBaselines ?? []).find((b) =>
      matchesBaselineRepo(b, {
        sourceId: file.sourceId,
        repository: file.repository,
        branch: file.branch,
      }),
    );
    const baselineSha = matchedBaseline?.commitSha;
    if (baselineSha) {
      const oldContent = await readGitFileAtCommit(
        file.repoRoot,
        baselineSha,
        file.path,
      );
      if (oldContent === null || u.sha256Hex(oldContent) !== file.contentHash) {
        return `配置文件 ${file.path} 相对代码基线 ${baselineSha.slice(0, 12)} 已变更`;
      }
      return null;
    }
    const ctrlSha = ctrl.resource
      ? REPO_SHA_URI_RE.exec(ctrl.resource)?.[1]
      : undefined;
    if (ctrlSha) {
      const oldContent = await readGitFileAtCommit(
        file.repoRoot,
        ctrlSha,
        file.path,
      );
      if (oldContent === null || u.sha256Hex(oldContent) !== file.contentHash) {
        return `配置文件 ${file.path} 相对锁定版本 ${ctrlSha.slice(0, 12)} 已变更`;
      }
      return null;
    }
  }

  const matchingPin = (scenarioDef.inputs ?? []).find((pin) => {
    const k = okf.sourceKey(pin.resource);
    return (
      k === fileResKey ||
      k === `doc://${file.sourceId}` ||
      normalizeFileTail(k) === fileTail
    );
  });
  if (matchingPin) {
    const liveSnap =
      snapshots.get(okf.sourceKey(matchingPin.resource)) ??
      snapshots.get(`doc://${file.sourceId}`);
    const currentHash = liveSnap?.version ?? file.contentHash;
    if (currentHash !== matchingPin.version) {
      return `配置来源 ${file.path} 的内容哈希已偏离场景锁定版本`;
    }
    return null;
  }

  const matchingClaim = (report.claimBindings ?? []).find((cb) => {
    const k = okf.sourceKey(cb.resource);
    return (
      cb.controlIds?.includes(ctrl.id) ||
      k === fileResKey ||
      normalizeFileTail(k) === fileTail
    );
  });
  if (matchingClaim && matchingClaim.state === "changed") {
    return `配置绑定 ${matchingClaim.resource} 已变更`;
  }

  if (ctrl.defaultValue !== undefined) {
    const liveVal = extractLiveConfigControlValue(
      file.path,
      file.text,
      ctrl.key,
    );
    if (liveVal !== undefined && liveVal !== ctrl.defaultValue.trim()) {
      return `开关 ${ctrl.key} 在 ${file.path} 中的值由 ${ctrl.defaultValue} 变为 ${liveVal}`;
    }
  }

  if (
    file.repoRoot &&
    (await hasUncommittedGitChange(file.repoRoot, file.path))
  ) {
    return `配置文件 ${file.path} 存在未提交的本地修改`;
  }

  const matchingEv = report.evidence.find((ev) => {
    const k = okf.sourceKey(ev.resource);
    return (
      k === fileResKey ||
      k === `doc://${file.sourceId}` ||
      normalizeFileTail(k) === fileTail
    );
  });
  if (matchingEv && matchingEv.state === "changed") {
    return `配置证据 ${matchingEv.resource} 已变更`;
  }

  if (verifiedAtMs && file.mtimeMs && file.mtimeMs > verifiedAtMs) {
    return `配置文件 ${file.path} 在最近核验之后被修改`;
  }

  return null;
}

async function proposeAuditUpdate(
  s: KbService,
  auth: AuthActor,
  kb: S.KnowledgeBase,
  pagesByPath: ReadonlyMap<string, S.OkfPageSummary>,
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
  repos: readonly LoadedRepoMeta[],
  report: S.ScenarioReport,
  scenarioFindings: readonly S.ScenarioAuditFinding[],
  detectedControls: readonly S.ScenarioRuntimeControl[],
) {
  const existingOpen = (
    await s.db.listKbProposals(kb.id, {
      path: report.path,
      status: "open",
      limit: 1,
      offset: 0,
    })
  ).items[0];
  if (existingOpen) return { proposal: existingOpen, created: false };

  const currentPage = pagesByPath.get(report.path);
  if (!currentPage?.scenario) return null;

  const crossKbIds = [
    ...new Set([
      ...report.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
      ...(report.chains ?? []).flatMap((ch) =>
        ch.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
      ),
      ...(report.sharedDependencies ?? []).flatMap((d) =>
        d.kbId ? [d.kbId] : [],
      ),
    ]),
  ].filter((id) => id !== kb.id);

  const compiled = await compileScenario(
    s,
    auth,
    kb.id,
    u.clean({
      scenario: report.path,
      mode: "fallback" as const,
      includeCrossKbIds: crossKbIds.length ? crossKbIds : undefined,
    }),
  );

  const updatedBaselines = (
    compiled.draft?.repoBaselines ??
    report.repoBaselines ??
    []
  ).map((b) => {
    const live = findLiveRepoForBaseline(repos, b);
    return live?.commitSha
      ? u.clean({
          ...b,
          sourceId: live.sourceId || b.sourceId,
          commitSha: live.commitSha,
          branch: live.branch ?? b.branch,
        })
      : b;
  });

  const liveControlByKey = new Map(
    detectedControls.map((c) => [c.key.toLowerCase(), c]),
  );
  const updatedControls = (
    compiled.draft?.controls ??
    report.controls ??
    []
  ).map((ctrl) => {
    const live = liveControlByKey.get(ctrl.key.toLowerCase());
    if (!live) return ctrl;
    return u.clean({
      ...ctrl,
      condition: live.condition || ctrl.condition,
      defaultValue: live.defaultValue ?? ctrl.defaultValue,
      resource: live.resource ?? ctrl.resource,
    });
  });

  const findingLines = scenarioFindings.map(
    (f) =>
      `- [${f.kind}] ${f.message}${f.resource ? ` (\`${f.resource}\`)` : ""}`,
  );
  const findingQuestions = scenarioFindings
    .filter(
      (f) => f.severity === "critical" || f.kind === "config_control_changed",
    )
    .map((f) => `[自查] ${f.message}`.slice(0, 1000));

  if (compiled.draft && currentPage.status !== "draft") {
    const baseBody = compiled.draft.body.trimEnd();
    const auditSection = `\n\n### 自查发现与待复核项\n\n${findingLines.join("\n")}`;
    const body = (baseBody + auditSection).slice(0, 50_000);
    const mergedQuestions = [
      ...new Set([...compiled.draft.questions, ...findingQuestions]),
    ];
    const nextDraft: S.SaveScenario = {
      ...compiled.draft,
      body,
      questions: mergedQuestions,
      ...(updatedControls.length ? { controls: updatedControls } : {}),
      ...(updatedBaselines.length ? { repoBaselines: updatedBaselines } : {}),
    };
    const res = await saveBusinessPage(s, auth, kb.id, nextDraft);
    if ("proposal" in res) return { proposal: res.proposal, created: true };
  }

  const rawMd = (await s._getPageRecord(kb, report.path)).page.markdown;
  const { block, body: rawBody } = okf.splitFrontmatter(rawMd);
  const prose = S.scenarioBody(rawBody);
  const updatedBody =
    `${prose}\n\n### 自查发现与待复核项\n\n${findingLines.join("\n")}`.slice(
      0,
      50_000,
    );
  const def = currentPage.scenario;
  const nextDef: S.ScenarioDefinition = u.clean({
    ...def,
    controls: updatedControls.length ? updatedControls : def.controls,
    repoBaselines: updatedBaselines.length
      ? updatedBaselines
      : def.repoBaselines,
    questions: [...new Set([...def.questions, ...findingQuestions])],
  });
  const day = new Date().toISOString().slice(0, 10);
  let md = `---\n${block}\n---\n\n${updatedBody}\n`;
  md = okf.setFrontmatterField(md, "updated", day);
  md = okf.setFrontmatterValue(md, S.SCENARIO_KEY, nextDef);
  md = await renderReferences(
    s,
    kb,
    report.path,
    nextDef,
    md,
    pagesByPath,
    snapshots,
  );
  const { proposal } = await s.createProposal(auth, kb.id, {
    path: report.path,
    markdown: md,
    baseVersionHash: currentPage.versionHash,
    summary:
      `自查发现 ${scenarioFindings.length} 项变更：「${report.title}」`.slice(
        0,
        400,
      ),
    blockOnDlp: true,
  });
  return { proposal, created: true };
}

export async function runScenarioSelfAuditImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.ScenarioAuditRequest & { trigger?: S.ScenarioAuditTrigger } = {},
): Promise<S.ScenarioAuditRun> {
  const perm = await s.requireKbPermission(auth, kbId, "page:write");
  const { kb } = perm;
  const mode: S.ScenarioAuditMode = input.mode ?? "full_self_audit";
  const trigger: S.ScenarioAuditTrigger = input.trigger ?? "manual";
  const [pages, sources, snapshots, graph] = await Promise.all([
    s.listPagesForKb(kb),
    s.db.listDataSources(kb.id),
    s.sourceSnapshots(kb),
    s.getGraphForKb(kb),
  ]);
  const pagesByPath = new Map(pages.map((p) => [p.path, p]));
  const graphNodes = new Map(graph.nodes.map((n) => [n.id + ".md", n]));
  const { lookup } = await loadWorkspaceKbPages(s, auth, kb, [], {
    basePages: pages,
    loadAllWorkspaceKbs: true,
  });

  const refs = pages.flatMap((page) =>
    page.scenario
      ? [
          page.path,
          page.scenario.domain,
          ...page.scenario.steps
            .filter((st) => !st.refKbId || st.refKbId === kb.id)
            .map((st) => st.page),
          ...(page.scenario.chains ?? []).flatMap((ch) =>
            ch.steps
              .filter((st) => !st.refKbId || st.refKbId === kb.id)
              .map((st) => st.page),
          ),
        ]
      : [],
  );
  const outdated = refs.length
    ? await s.claimsService
        .inspectKbClaims(kb.id, [...new Set(refs)])
        .then(({ issues }) => new Set(issues.map((i) => i.page)))
    : new Set<string>();

  const targetPaths = input.scenarioPaths?.length
    ? new Set(input.scenarioPaths.map((p) => u.normalizePagePath(p)))
    : null;
  const reports = okf
    .inspectScenarios(kb.id, pages, outdated, snapshots, lookup)
    .filter((r) => !targetPaths || targetPaths.has(r.path));

  const lastAudit =
    mode === "incremental"
      ? (await s.db.listScenarioAudits(kb.id, 1, 0)).items[0]
      : undefined;
  const lastAuditMs = lastAudit ? Date.parse(lastAudit.createdAt) : 0;

  const { repoFiles: allLoadedFiles, repos } = await loadKbRepoFiles(
    s,
    kb.id,
    sources,
    { includeConfigSources: true },
  );

  const scannedFiles =
    mode === "incremental" && lastAuditMs > 0
      ? allLoadedFiles.filter((f) => {
          const src = sources.find((x) => x.id === f.sourceId);
          const srcUpdated = src ? Date.parse(src.updatedAt) : 0;
          const fileModified = f.mtimeMs ?? 0;
          return (
            fileModified >= lastAuditMs ||
            srcUpdated >= lastAuditMs ||
            f.isConfig ||
            reports.some((r) =>
              (r.repoBaselines ?? []).some(
                (b) =>
                  matchesBaselineRepo(b, {
                    sourceId: f.sourceId,
                    repository: f.repository,
                    branch: f.branch,
                  }) && Boolean(f.commitSha && f.commitSha !== b.commitSha),
              ),
            )
          );
        })
      : allLoadedFiles;

  const effectiveFiles =
    scannedFiles.length > 0 ? scannedFiles : allLoadedFiles;
  const fileByResource = new Map<string, LoadedRepoFile>();
  for (const f of effectiveFiles) {
    fileByResource.set(f.resourceUri, f);
    fileByResource.set(okf.sourceKey(f.resourceUri), f);
  }
  const allSignals = okf.extractRepoSignals(effectiveFiles);
  const allConfigFiles = effectiveFiles.filter((f) => f.isConfig);

  const findings: S.ScenarioAuditFinding[] = [];
  const findingKeys = new Set<string>();
  const addFinding = (
    dedupKey: string,
    finding: Omit<S.ScenarioAuditFinding, "id">,
  ) => {
    if (findingKeys.has(dedupKey)) return;
    findingKeys.add(dedupKey);
    findings.push({ id: u.makeId("fnd", 10), ...finding });
  };

  for (const report of reports) {
    const pageSummary = pagesByPath.get(report.path);
    const scenarioDef = pageSummary?.scenario;
    if (!pageSummary || !scenarioDef) continue;

    const registeredResourceKeys = new Set<string>();
    const registeredTails = new Set<string>();
    const registerResource = (raw?: string) => {
      if (!raw) return;
      const canonical = okf.canonicalEvidence(raw, snapshots);
      const k1 = okf.sourceKey(raw);
      const k2 = okf.sourceKey(canonical);
      registeredResourceKeys.add(k1);
      registeredResourceKeys.add(k2);
      const t1 = normalizeFileTail(k1);
      const t2 = normalizeFileTail(k2);
      if (t1) registeredTails.add(t1);
      if (t2) registeredTails.add(t2);
    };

    for (const ev of report.evidence) {
      registerResource(ev.resource);
      for (const cit of ev.citations) registerResource(cit.resource);
    }
    for (const cb of report.claimBindings ?? []) registerResource(cb.resource);
    for (const ctrl of report.controls ?? []) registerResource(ctrl.resource);
    for (const pin of scenarioDef.inputs ?? []) registerResource(pin.resource);

    const localStepPages = [
      report.path,
      ...report.steps
        .filter((st) => !st.refKbId || st.refKbId === kb.id)
        .map((st) => st.page),
      ...(report.chains ?? []).flatMap((ch) =>
        ch.steps
          .filter((st) => !st.refKbId || st.refKbId === kb.id)
          .map((st) => st.page),
      ),
    ];
    for (const lp of localStepPages) {
      for (const src of pagesByPath.get(lp)?.sources ?? []) {
        registerResource(src.resource);
      }
    }

    const isRegisteredFile = (file?: LoadedRepoFile, resource?: string) => {
      if (resource) {
        const rk = okf.sourceKey(resource);
        if (registeredResourceKeys.has(rk)) return true;
        const rt = normalizeFileTail(rk);
        if (rt && registeredTails.has(rt)) return true;
      }
      if (!file) return false;
      const fk = okf.sourceKey(file.resourceUri);
      if (registeredResourceKeys.has(fk)) return true;
      const ft = normalizeFileTail(file.path);
      return [...registeredTails].some(
        (t) => t === ft || t.endsWith(`/${ft}`) || ft.endsWith(`/${t}`),
      );
    };

    const registeredRepoFiles = effectiveFiles.filter((f) =>
      isRegisteredFile(f, f.resourceUri),
    );
    const registeredSignals = okf.extractRepoSignals(registeredRepoFiles);
    const scenarioTextParts = [
      report.title,
      ...report.aliases,
      graphNodes.get(report.path)?.body ?? "",
      ...localStepPages.map((lp) => graphNodes.get(lp)?.body ?? ""),
      ...report.steps.flatMap((st) => [
        st.action,
        st.symbol ?? "",
        st.when ?? "",
      ]),
      ...(report.chains ?? []).flatMap((ch) => [
        ch.id,
        ch.name,
        ch.entry,
        ch.condition ?? "",
        ...ch.steps.flatMap((st) => [st.action, st.symbol ?? ""]),
      ]),
      ...(report.claimBindings ?? []).map((cb) => cb.statement),
      ...registeredRepoFiles.map((f) => f.text),
    ];
    const scenarioContextText = scenarioTextParts.join("\n");

    const ownedTopics = new Set<string>(
      registeredSignals.mqConsumers.map((m) => m.topic),
    );
    for (const m of allSignals.mqConsumers) {
      if (m.topic.length >= 3 && scenarioContextText.includes(m.topic)) {
        ownedTopics.add(m.topic);
      }
    }

    const ownedSymbols = new Set<string>(
      [
        ...(report.research?.symbols ?? []),
        ...report.steps.flatMap((st) => (st.symbol ? [st.symbol] : [])),
        ...(report.chains ?? []).flatMap((ch) => [
          ch.entry,
          ...ch.steps.flatMap((st) => (st.symbol ? [st.symbol] : [])),
        ]),
        ...registeredSignals.perFile.flatMap((pf) => pf.definedSymbols),
        ...registeredSignals.registrations.map((r) => r.target),
      ].filter((sym) => sym.length >= 4),
    );

    const ownedRoutes = new Set<string>();
    for (const r of registeredSignals.registrations) {
      ownedRoutes.add(r.target);
      const m = /(\/[\w{}:./-]+)/u.exec(r.target);
      if (m?.[1]) ownedRoutes.add(m[1]);
    }
    for (const sym of ownedSymbols) {
      const m = /(\/[\w{}:./-]{2,})/u.exec(sym);
      if (m?.[1]) ownedRoutes.add(m[1]);
    }

    for (const m of allSignals.mqConsumers) {
      if (m.role !== "consumer" || !ownedTopics.has(m.topic)) continue;
      const file = m.resource ? fileByResource.get(m.resource) : undefined;
      if (isRegisteredFile(file, m.resource)) continue;
      const res =
        m.resource && m.line ? `${m.resource}#L${m.line}` : m.resource;
      addFinding(
        `unregistered_consumer:${report.path}:${m.topic}:${m.handler}:${m.resource ?? ""}`,
        {
          kind: "unregistered_consumer",
          severity: "critical",
          scenarioPath: report.path,
          scenarioTitle: report.title,
          message: `发现未登记的异步消费者 ${m.handler}（订阅主题 ${m.topic}）`,
          ...(res ? { resource: res } : {}),
          symbol: m.handler,
          ...(file?.repository ? { repository: file.repository } : {}),
          recommendedAction: `核验 ${m.handler} 并将其纳入场景「${report.title}」的异步链路与证据清单`,
        },
      );
    }

    for (const reg of allSignals.registrations) {
      const file = reg.resource ? fileByResource.get(reg.resource) : undefined;
      if (!file || isRegisteredFile(file, reg.resource)) continue;
      const callsOwned =
        allSignals.reverseCallers.some(
          (rc) =>
            rc.resource === reg.resource &&
            (ownedSymbols.has(rc.target) || ownedRoutes.has(rc.target)),
        ) ||
        [...ownedSymbols].some(
          (sym) => sym.length >= 5 && file.text.includes(sym),
        ) ||
        ownedRoutes.has(reg.target);
      if (!callsOwned) continue;
      const res =
        reg.resource && reg.line
          ? `${reg.resource}#L${reg.line}`
          : reg.resource;
      addFinding(
        `unregistered_entrypoint:${report.path}:${reg.target}:${reg.resource ?? ""}`,
        {
          kind: "unregistered_entrypoint",
          severity: "warning",
          scenarioPath: report.path,
          scenarioTitle: report.title,
          message: `发现未登记的业务入口 [${reg.kind}] ${reg.target} 引用了该场景的核心符号`,
          ...(res ? { resource: res } : {}),
          symbol: reg.target,
          ...(file.repository ? { repository: file.repository } : {}),
          recommendedAction: `检查入口 ${reg.target} 是否应注册为场景「${report.title}」的分支链路`,
        },
      );
    }

    for (const comp of allSignals.compensations) {
      const file = comp.resource
        ? fileByResource.get(comp.resource)
        : undefined;
      if (!file || isRegisteredFile(file, comp.resource)) continue;
      const related =
        [...ownedTopics].some((t) => file.text.includes(t)) ||
        [...ownedSymbols].some(
          (sym) => sym.length >= 5 && file.text.includes(sym),
        );
      if (!related) continue;
      const res =
        comp.resource && comp.line
          ? `${comp.resource}#L${comp.line}`
          : comp.resource;
      addFinding(
        `unregistered_compensation:${report.path}:${comp.symbol}:${comp.resource ?? ""}`,
        {
          kind: "unregistered_compensation",
          severity: "warning",
          scenarioPath: report.path,
          scenarioTitle: report.title,
          message: `发现未登记的补偿/重试逻辑 [${comp.kind}] ${comp.symbol}`,
          ...(res ? { resource: res } : {}),
          symbol: comp.symbol,
          ...(file.repository ? { repository: file.repository } : {}),
          recommendedAction: `核验 ${comp.symbol} 并补充至场景「${report.title}」的异常与补偿链路`,
        },
      );
    }

    const latestVerifiedMs = pageSummary.verified
      .map((v) => (v.at ? Date.parse(v.at) : Number.NaN))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => b - a)[0];

    for (const ctrl of report.controls ?? []) {
      const ctrlKeyLower = ctrl.key.toLowerCase();
      const candidateFiles = allConfigFiles.filter(
        (f) =>
          f.text.includes(ctrl.key) ||
          (ctrlKeyLower.length >= 4 &&
            f.text.toLowerCase().includes(ctrlKeyLower)) ||
          (ctrl.resource &&
            normalizeFileTail(ctrl.resource) === normalizeFileTail(f.path)),
      );
      for (const file of candidateFiles) {
        const reason = await detectControlFileChange(
          ctrl,
          file,
          report,
          scenarioDef,
          latestVerifiedMs,
          snapshots,
        );
        if (!reason) continue;
        addFinding(
          `config_control_changed:${report.path}:${ctrl.key}:${file.path}`,
          {
            kind: "config_control_changed",
            severity: "critical",
            scenarioPath: report.path,
            scenarioTitle: report.title,
            message: `运行时控制 ${ctrl.key} 变更：${reason}`,
            resource: file.resourceUri,
            controlKey: ctrl.key,
            ...(file.repository ? { repository: file.repository } : {}),
            recommendedAction: `核验配置 ${file.path} 中 ${ctrl.key} 的生效环境与灰度条件并更新场景文档`,
          },
        );
      }
    }

    for (const base of report.repoBaselines ?? []) {
      const live = findLiveRepoForBaseline(repos, base);
      if (!live?.commitSha || live.commitSha === base.commitSha) continue;
      addFinding(
        `repo_baseline_behind:${report.path}:${base.repository}:${live.commitSha}`,
        {
          kind: "repo_baseline_behind",
          severity: "warning",
          scenarioPath: report.path,
          scenarioTitle: report.title,
          message: `仓库 ${base.repository} 已前进至 ${live.commitSha.slice(0, 12)}，场景基线仍停留在 ${base.commitSha.slice(0, 12)}`,
          repository: base.repository,
          recommendedAction: `重新编纂或核验场景「${report.title}」以推进代码基线`,
        },
      );
    }

    for (const dep of report.sharedDependencies ?? []) {
      if (dep.state !== "changed" && dep.state !== "missing") continue;
      const refId = dep.kbId ? `${dep.kbId}:${dep.page}` : dep.page;
      addFinding(`shared_dependency_changed:${report.path}:${refId}`, {
        kind: "shared_dependency_changed",
        severity: "warning",
        scenarioPath: report.path,
        scenarioTitle: report.title,
        message: `共享依赖「${dep.title ?? dep.page}」(${refId}) 状态为 ${dep.state}`,
        resource: refId,
        resourceKind:
          dep.kind === "scenario" ? "scenario" : "shared_capability",
        ...(dep.chainId ? { chainId: dep.chainId } : {}),
        recommendedAction: `复核共享能力 ${refId} 的变更对场景「${report.title}」的影响`,
      });
    }
    for (const st of [
      ...report.steps,
      ...(report.chains?.flatMap((c) => c.steps) ?? []),
    ]) {
      if (
        (st.refKind !== "shared_capability" && st.refKind !== "scenario") ||
        !["changed", "missing", "cycle"].includes(st.state)
      )
        continue;
      const refId = st.refKbId ? `${st.refKbId}:${st.page}` : st.page;
      addFinding(`shared_dependency_changed:${report.path}:${refId}`, {
        kind: "shared_dependency_changed",
        severity: "warning",
        scenarioPath: report.path,
        scenarioTitle: report.title,
        message: `关联${st.refKind === "scenario" ? "场景" : "共享能力"}「${st.title ?? st.page}」(${refId}) 状态为 ${st.state}`,
        resource: refId,
        resourceKind:
          st.refKind === "scenario" ? "scenario" : "shared_capability",
        ...(st.chainId ? { chainId: st.chainId } : {}),
        recommendedAction: `核验 ${refId} 并更新场景「${report.title}」`,
      });
    }
  }

  const createdRequestIds: string[] = [];
  if (input.escalateGaps && findings.length) {
    const actionable = findings.filter(
      (f) => f.severity === "critical" || f.severity === "warning",
    );
    const { createdIds, byQuestion } = await escalateBlockingGaps(
      s,
      auth,
      kb.id,
      actionable.map((f) => ({
        kind: f.kind,
        question: `${f.scenarioTitle ?? f.scenarioPath}: ${f.message}`,
        evidenceRef: f.resource,
      })),
    );
    createdRequestIds.push(...createdIds);
    for (const f of actionable) {
      const qKey = `${f.scenarioTitle ?? f.scenarioPath}: ${f.message}`
        .trim()
        .toLowerCase();
      const reqId = byQuestion.get(qKey);
      if (reqId) f.requestId = reqId;
    }
  }

  const createdProposalIds: string[] = [];
  if (input.autoPropose && findings.length) {
    const byScenario = new Map<string, S.ScenarioAuditFinding[]>();
    for (const f of findings) {
      const list =
        byScenario.get(f.scenarioPath) ??
        byScenario.set(f.scenarioPath, []).get(f.scenarioPath)!;
      list.push(f);
    }
    for (const [scenarioPath, scenarioFindings] of byScenario) {
      const report = reports.find((r) => r.path === scenarioPath);
      if (!report) continue;
      const result = await proposeAuditUpdate(
        s,
        auth,
        kb,
        pagesByPath,
        snapshots,
        repos,
        report,
        scenarioFindings,
        allSignals.detectedControls,
      ).catch((err: unknown) => {
        s._warn("scenario_audit_propose_failed", {
          kbId: kb.id,
          scenarioPath,
          error: errorMessage(err),
        });
        return null;
      });
      if (!result) continue;
      if (result.created) createdProposalIds.push(result.proposal.id);
      for (const f of scenarioFindings) f.proposalId = result.proposal.id;
    }
  }

  const countsByKind: Record<string, number> = {};
  for (const f of findings)
    countsByKind[f.kind] = (countsByKind[f.kind] ?? 0) + 1;

  const status: S.ScenarioAuditStatus = !findings.length
    ? "clean"
    : createdProposalIds.length > 0
      ? "proposed"
      : "findings_detected";

  const audit: S.ScenarioAuditRun = {
    id: u.makeId("saud", 14),
    kbId: kb.id,
    trigger,
    mode,
    status,
    summary: {
      scannedScenarios: reports.length,
      scannedFiles: effectiveFiles.length,
      totalFindings: findings.length,
      countsByKind,
      createdProposalIds,
      createdRequestIds,
    },
    findings,
    createdAt: new Date().toISOString(),
  };

  await s.db.saveScenarioAudit(audit);
  await s._audit(
    auth,
    kb.workspaceId,
    "scenario.audit",
    "scenario_audit",
    audit.id,
    {
      kbId: kb.id,
      mode,
      trigger,
      status,
      scannedScenarios: reports.length,
      scannedFiles: effectiveFiles.length,
      totalFindings: findings.length,
      createdProposals: createdProposalIds.length,
      createdRequests: createdRequestIds.length,
    },
    perm,
  );
  return audit;
}

export async function listScenarioAuditsImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  params: { page?: number; pageSize?: number } = {},
): Promise<S.ScenarioAuditHistory> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const page = Math.max(1, Math.trunc(params.page ?? 1));
  const pageSize = Math.min(
    100,
    Math.max(1, Math.trunc(params.pageSize ?? 20)),
  );
  const offset = (page - 1) * pageSize;
  const { items, total } = await s.db.listScenarioAudits(
    kbId,
    pageSize,
    offset,
  );
  return { items, pagination: buildPaginationMeta(total, offset, pageSize) };
}

export async function getScenarioAuditImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  auditId: string,
): Promise<S.ScenarioAuditRun> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const run = await s.db.getScenarioAudit(kbId, auditId);
  if (!run) throw notFound(`Scenario audit "${auditId}" not found.`);
  return run;
}

export async function tickScheduledScenarioAudits(
  s: KbService,
  now = new Date(),
): Promise<number> {
  let triggered = 0;
  const kbs = await s.db.listKnowledgeBases();
  for (const kb of kbs) {
    if (activeAuditKbs.has(kb.id) || (kb.pageCount ?? 0) === 0) continue;
    const pages = await s.listPagesForKb(kb);
    if (!pages.some((p) => p.scenario?.research?.autoUpdate)) continue;
    const last = (await s.db.listScenarioAudits(kb.id, 1, 0)).items[0];
    if (last && now.getTime() - Date.parse(last.createdAt) < DAY_MS) continue;
    const release = await s.jobQueue.acquireNamedLock(
      `okf:lock:scenario-audit:${kb.id}`,
      300_000,
    );
    if (!release) continue;
    activeAuditKbs.add(kb.id);
    triggered += 1;
    const sp = workspaceSystemPrincipal(
      kb.workspaceId,
      "okf-kb/scenario-audit",
    );
    void s.db
      .tryWithAdvisoryLock(`audit:kb:${kb.id}`, () =>
        runScenarioSelfAuditImpl(s, sp, kb.id, {
          mode: "full_self_audit",
          autoPropose: true,
          escalateGaps: true,
          trigger: "scheduled",
        }),
      )
      .catch((err: unknown) => {
        s._warn("scheduled_scenario_audit_failed", {
          kbId: kb.id,
          error: errorMessage(err),
        });
      })
      .finally(async () => {
        activeAuditKbs.delete(kb.id);
        await release();
      });
  }
  return triggered;
}
