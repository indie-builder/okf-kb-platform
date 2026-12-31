import * as okf from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../../lib/pagination.js";
import type { AuthPrincipal } from "../auth.js";
import { badRequest, conflict, errorMessage, notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import { runBenchmarkImpl } from "./benchmark-ops.js";
import * as u from "./text-utils.js";
import { type AuthActor, toPrincipal } from "./types.js";

const EVAL_SUITE_GENERATOR_VERSION = "eval-gen-v1";
const EVAL_SUITE_EVALUATOR_VERSION = "okf-eval-v1";
const DEFAULT_BENCHMARK_ARMS: readonly S.BenchmarkArm[] = [
  "no-kb",
  "rag",
  "scenario-kb",
];

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PATH_TOKEN_RE =
  /(?:https?:\/\/|(?:repo|github|gitlab|git|doc):\/\/|\[\[|\]\(|[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*\.md\b|\b[A-Za-z0-9_.-]+\.md\b)/iu;
const PUNCT_OR_UNDERSCORE_RE = /[^\p{L}\p{N}\s]|_/u;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const routeKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const ABSTENTION_QUERY_POOL: readonly string[] = [
  "How do paleoclimatologists calibrate Antarctic ice-core deuterium isotope ratios for Pleistocene temperature reconstruction?",
  "What orbital resonance stabilizes the Galilean moons Io, Europa, and Ganymede around Jupiter?",
  "How does CRISPR-Cas9 protospacer adjacent motif recognition govern guide RNA cleavage specificity in bacteriophages?",
  "Explain the thermodynamic efficiency limits of supercritical CO2 Brayton cycles in geothermal power turbines.",
  "How are acoustic metamaterials engineered to produce negative refractive index for underwater sonar cloaking?",
  "What crystallographic defects control martensitic phase transformations in nickel-titanium shape-memory alloys?",
  "How does radiocarbon calibration correct for marine reservoir age offsets in Holocene coastal archaeology?",
  "Explain how adaptive optics deformable mirrors compensate for Kolmogorov atmospheric turbulence in infrared telescopes.",
  "What enzymatic pathways regulate nitrogen fixation inside symbiotic Rhizobium root nodules of leguminous plants?",
  "How do magnetohydrodynamic instabilities limit plasma confinement time in stellarator fusion reactors?",
  "Explain the signal processing pipeline for synthetic aperture radar interferometry used to measure volcanic ground deformation.",
  "How do deep-sea hydrothermal vent chemosynthetic bacteria oxidize hydrogen sulfide under abyssal hydrostatic pressure?",
  "What acoustic impedance matching techniques minimize ultrasonic transducer ringing in medical echocardiography probes?",
  "How does ferroelectric domain wall pinning affect hysteresis fatigue in lead zirconate titanate piezoelectric ceramics?",
  "Explain how paleomagnetic striping across mid-ocean ridges constrains seafloor spreading rates during geomagnetic reversals.",
  "What photochemical reactions drive stratospheric ozone depletion on polar stratospheric cloud surfaces?",
];

export interface PostSyncAutoEvalResult {
  status: "completed" | "skipped" | "failed";
  detail: string;
  evaluatedRevisionSha?: string;
  evaluationRunId?: string | null;
  benchmarkRunId?: string | null;
}

const normText = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

const normRepo = (value: string) => value.trim().replace(/\/+$/u, "");

const stripRepoResourcePath = (raw: string) => {
  const base = raw.trim().split("#", 1)[0] ?? "";
  const withRef = /^[a-z][a-z0-9+.-]*:\/\/[^#]*?@[^/#]+\/(.+)$/iu.exec(base);
  if (withRef) return withRef[1]!.replace(/^\/+/u, "");
  return base.replace(/^repo:\/\//iu, "").replace(/^\/+/u, "");
};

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

const deriveReportRepos = (report: S.ScenarioReport): string[] => {
  const repos = new Set(
    (report.repoBaselines ?? []).map((b) => normRepo(b.repository)),
  );
  const hasBaselines = repos.size > 0;
  for (const ev of report.evidence) {
    const base = ev.resource.replace(/#.*$/u, "").trim();
    const at = base.indexOf("@");
    if (at > 0 && /^[a-z][a-z0-9+.-]*:\/\//iu.test(base)) {
      repos.add(normRepo(base.slice(0, at)));
      continue;
    }
    if (!hasBaselines && base.startsWith("repo://")) {
      const rest = base.slice(7);
      const slash = rest.indexOf("/");
      if (slash > 0) repos.add(rest.slice(0, slash));
    }
  }
  return uniqueStrings(repos);
};

const sanitizeQueryPhrase = (raw: string) =>
  raw
    .replace(/\b[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.md\b/giu, "")
    .replace(/\b(?:repo|github|gitlab|git|doc):\/\/\S+/giu, "")
    .replace(/\s+/gu, " ")
    .trim();

const promptFieldsForTask = (
  task: S.BenchmarkTaskSpec,
): Array<[string, string]> => {
  const fields: Array<[string, string]> = [
    ["id", task.id],
    ["title", task.title],
    ["query", task.query],
  ];
  if (task.prompt) fields.push(["prompt", task.prompt]);
  if (task.scenario) fields.push(["scenario", task.scenario]);
  if (task.chain) fields.push(["chain", task.chain]);
  if (task.repository) fields.push(["repository", task.repository]);
  if (task.environment) fields.push(["environment", task.environment]);
  if (task.activeFiles?.length) {
    for (const file of task.activeFiles) {
      if (file.trim()) fields.push(["activeFiles", file]);
    }
    if (task.activeFiles.length > 1) {
      fields.push(["activeFiles", task.activeFiles.join(", ")]);
    }
  }
  if (task.checkCommand) fields.push(["checkCommand", task.checkCommand]);
  return fields;
};

interface LeakageTarget {
  label: string;
  rawToken: string;
  normToken: string;
  mode: "substring" | "boundary";
  boundaryRe?: RegExp;
}

const makeBoundaryRe = (normToken: string) =>
  new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(normToken)}(?:$|[^a-z0-9_])`, "u");

const matchesLeakageTarget = (
  normValue: string,
  target: LeakageTarget,
): boolean =>
  target.mode === "substring"
    ? normValue.includes(target.normToken)
    : (target.boundaryRe ?? makeBoundaryRe(target.normToken)).test(normValue);

const buildTaskLeakageTargets = (
  task: Pick<
    S.BenchmarkTaskSpec,
    | "expectedScenarios"
    | "requiredPages"
    | "requiredFacts"
    | "requiredControls"
    | "requiredEvidenceResources"
    | "compatibilityConstraints"
  >,
): LeakageTarget[] => {
  const targets: LeakageTarget[] = [];
  const addTarget = (
    label: string,
    rawToken: string,
    minLen: number,
    modeFor: (normToken: string) => "substring" | "boundary",
    stripLeadingSlash = false,
  ) => {
    const cleaned = stripLeadingSlash
      ? rawToken.trim().replace(/^\/+/u, "")
      : rawToken.trim();
    const normToken = normText(cleaned);
    if (!normToken || normToken.length < minLen) return;
    const mode = modeFor(normToken);
    targets.push({
      label,
      rawToken: cleaned,
      normToken,
      mode,
      ...(mode === "boundary" ? { boundaryRe: makeBoundaryRe(normToken) } : {}),
    });
  };

  for (const s of task.expectedScenarios ?? []) {
    addTarget("expectedScenarios", s, 1, () => "substring", true);
  }
  for (const p of task.requiredPages ?? []) {
    addTarget("requiredPages", p, 1, () => "substring", true);
  }
  for (const f of task.requiredFacts ?? []) {
    addTarget("requiredFacts", f, 3, (nt) =>
      nt.length >= 6 ? "substring" : "boundary",
    );
  }
  for (const constraint of task.compatibilityConstraints ?? []) {
    addTarget("compatibilityConstraints", constraint, 3, (nt) =>
      nt.length >= 6 ? "substring" : "boundary",
    );
  }
  for (const c of task.requiredControls ?? []) {
    addTarget("requiredControls", c, 2, (nt) =>
      nt.length >= 4 && PUNCT_OR_UNDERSCORE_RE.test(nt)
        ? "substring"
        : "boundary",
    );
  }
  for (const res of task.requiredEvidenceResources ?? []) {
    const trimmed = res.trim();
    if (!trimmed) continue;
    addTarget("requiredEvidenceResources", trimmed, 1, () => "substring");
    const base = trimmed.split("#", 1)[0]?.trim() ?? "";
    if (base && base !== trimmed) {
      addTarget("requiredEvidenceResources", base, 1, () => "substring");
    }
    const stripped = stripRepoResourcePath(trimmed);
    if (stripped && stripped !== trimmed && stripped !== base) {
      addTarget("requiredEvidenceResources", stripped, 3, () => "substring");
    }
    if (/^repo:\/\//iu.test(base) && stripped.includes("/")) {
      const tail = stripped.slice(stripped.indexOf("/") + 1);
      if (tail.length >= 4 && /[/.]/u.test(tail)) {
        addTarget("requiredEvidenceResources", tail, 4, () => "substring");
      }
    }
  }
  return targets;
};

export function checkBenchmarkTaskLeakage(
  tasks: readonly S.BenchmarkTaskSpec[],
): S.EvalSuiteLeakageReport {
  const findings: S.EvalSuiteLeakageFinding[] = [];
  const seen = new Set<string>();

  const pushFinding = (finding: S.EvalSuiteLeakageFinding) => {
    const key = `${finding.taskId}\0${finding.field}\0${normText(finding.leakedToken)}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };

  for (const task of tasks) {
    if (task.scenario?.trim()) {
      pushFinding({
        taskId: task.id,
        field: "scenario",
        severity: "error",
        leakedToken: task.scenario.trim(),
        message:
          'Benchmark task sets "scenario", which bypasses scenario discovery.',
      });
    }
    if (task.chain?.trim()) {
      pushFinding({
        taskId: task.id,
        field: "chain",
        severity: "error",
        leakedToken: task.chain.trim(),
        message: 'Benchmark task sets "chain", which bypasses chain discovery.',
      });
    }

    const renderedFields = promptFieldsForTask(task).map(([field, raw]) => ({
      field,
      normValue: normText(raw),
    }));
    const targets = buildTaskLeakageTargets(task);

    for (const { field, normValue } of renderedFields) {
      if (!normValue) continue;
      for (const target of targets) {
        if (matchesLeakageTarget(normValue, target)) {
          pushFinding({
            taskId: task.id,
            field,
            severity: "error",
            leakedToken: target.rawToken,
            message: `Prompt field "${field}" leaks ${target.label} value "${target.rawToken}".`,
          });
        }
      }
    }
  }

  return {
    checkedTasks: tasks.length,
    passed: findings.every((f) => f.severity !== "error"),
    findings,
  };
}

function extractDistinguishingFacts(
  markdowns: readonly string[],
  excludedNormTexts: readonly string[],
  maxFacts: number,
): string[] {
  const out: string[] = [];
  const seenNorm = new Set<string>();

  const accept = (candidate: string, minLen: number) => {
    const trimmed = candidate.trim();
    if (trimmed.length < minLen || trimmed.length > 160) return false;
    if (PATH_TOKEN_RE.test(trimmed)) return false;
    if (/^[|<#]/u.test(trimmed) || /^[-*_:\s|]+$/u.test(trimmed)) return false;
    if (!/\p{L}{2,}/u.test(trimmed)) return false;
    const nc = normText(trimmed);
    if (nc.length < Math.max(6, minLen) || seenNorm.has(nc)) return false;
    if (excludedNormTexts.some((ex) => ex.length > 0 && ex.includes(nc))) {
      return false;
    }
    seenNorm.add(nc);
    out.push(trimmed);
    return true;
  };

  const collectLines = (md: string) => {
    const { body } = okf.splitFrontmatter(md);
    const lines: string[] = [];
    let fenceChar: string | null = null;
    let fenceLen = 0;
    for (const rawLine of body.split(/\r?\n/u)) {
      const trimmed = rawLine.trim();
      if (fenceChar) {
        if (
          new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`, "u").test(
            rawLine,
          )
        ) {
          fenceChar = null;
          fenceLen = 0;
        }
        continue;
      }
      const open = /^[ ]{0,3}(`{3,}|~{3,})/u.exec(rawLine);
      if (open?.[1]) {
        fenceChar = open[1][0]!;
        fenceLen = open[1].length;
        continue;
      }
      if (!trimmed || /^#{1,6}\s/u.test(trimmed)) continue;
      if (/^<!--[\s\S]*-->$/u.test(trimmed)) continue;
      const stripped = trimmed
        .replace(/^(?:[-*+]|\d+[.)])\s+/u, "")
        .replace(/^>\s*/u, "")
        .trim();
      if (stripped) lines.push(stripped);
    }
    return lines;
  };

  const runPass = (minLen: number, splitLinks: boolean) => {
    for (const md of markdowns) {
      if (out.length >= maxFacts) return;
      for (const line of collectLines(md)) {
        if (out.length >= maxFacts) return;
        const segments = splitLinks
          ? line.split(/!?\[[^\]]*\]\([^)]*\)|\[\[[^\]]*\]\]/gu)
          : [line];
        for (const seg of segments) {
          if (out.length >= maxFacts) return;
          const clauses = seg
            .split(/(?<=[.!?。！？;；])(?:\s+|(?=[\p{Script=Han}]))/u)
            .map((c) => c.trim())
            .filter(Boolean);
          for (const clause of clauses) {
            if (out.length >= maxFacts) return;
            if (accept(clause, minLen)) break;
          }
          if (out.length < maxFacts && clauses.length !== 1) {
            accept(seg, minLen);
          }
        }
      }
    }
  };

  runPass(14, false);
  if (out.length < maxFacts) runPass(8, false);
  if (out.length < maxFacts) runPass(10, true);
  return out.slice(0, maxFacts);
}

const tidyPhrase = (value: string) =>
  value
    .replace(/\(\s*\)|\[\s*\]|（\s*）|「\s*」|""|''|``/gu, " ")
    .replace(/\s+([,.;:!?，。；：！？])/gu, "$1")
    .replace(/[-–—:/|,;·]+$/gu, "")
    .replace(/^[-–—:/|,;·]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

const scrubPhraseForTargets = (
  raw: string,
  targets: readonly LeakageTarget[],
): string => {
  let out = sanitizeQueryPhrase(raw).normalize("NFKC");
  const ordered = [...targets].sort(
    (a, b) => b.normToken.length - a.normToken.length,
  );
  for (let pass = 0; pass < 3; pass += 1) {
    const before = out;
    for (const target of ordered) {
      const tokenPat = escapeRegExp(target.normToken).replace(/\s+/gu, "\\s+");
      if (target.mode === "substring") {
        out = out.replace(new RegExp(tokenPat, "giu"), " ");
      } else {
        out = out.replace(
          new RegExp(`(?<![a-z0-9_])${tokenPat}(?![a-z0-9_])`, "giu"),
          " ",
        );
      }
    }
    out = tidyPhrase(out);
    if (out === before) break;
  }
  let cleaned = out;
  for (let i = 0; i < 3; i += 1) {
    const next = cleaned
      .replace(
        /(?:^|\s)(?:via|with|using|for|in|on|of|by|and|or|to|from)\s*$/iu,
        "",
      )
      .replace(/^(?:via|with|using|and|or)\s+/iu, "")
      .trim();
    const tidied = tidyPhrase(next);
    if (tidied === cleaned) break;
    cleaned = tidied;
  }
  return cleaned;
};

const matchReportChainsForQuery = (
  report: S.ScenarioReport,
  query: string,
): string[] => {
  const chains = report.chains ?? [];
  if (!chains.length) {
    return [
      ...new Set(
        report.steps.flatMap((step) => (step.chainId ? [step.chainId] : [])),
      ),
    ];
  }
  const q = routeKey(query);
  const direct = chains.filter((chain) => {
    const fields = [chain.id, chain.name, chain.entry].map(routeKey);
    return (
      Boolean(q) &&
      fields.some((f) => Boolean(f) && (q.includes(f) || f.includes(q)))
    );
  });
  if (direct.length) return direct.map((c) => c.id);
  const terms = [...new Set(S.tokenizeOkfBm25(query))];
  let best = 0;
  const scored: string[] = [];
  for (const chain of chains) {
    const title = [chain.id, chain.name, chain.entry].map(routeKey).join(" ");
    const detail = [
      chain.condition ?? "",
      ...chain.steps.flatMap((step) => [
        step.action,
        step.symbol ?? "",
        step.when ?? "",
      ]),
    ]
      .map(routeKey)
      .join(" ");
    const value = S.scenarioTermScore(terms, title, detail);
    if (!value || value < best) continue;
    if (value > best) {
      scored.length = 0;
      best = value;
    }
    scored.push(chain.id);
  }
  return scored.length ? scored : chains.map((c) => c.id);
};

function buildRoutingQuery(
  report: S.ScenarioReport,
  siblingReports: readonly S.ScenarioReport[],
): string {
  const siblingCollisionKeys = uniqueStrings(
    siblingReports.flatMap((other) => [
      routeKey(other.title),
      ...other.aliases.map(routeKey),
      routeKey(other.domain),
      ...(other.controls ?? []).flatMap((ctrl) => [
        routeKey(ctrl.key),
        routeKey(ctrl.condition),
        ...ctrl.environments.map(routeKey),
      ]),
      ...other.evidence.map((ev) => routeKey(ev.title ?? "")),
    ]),
  ).filter((k) => k.length >= 2);
  const siblingStepKeys = new Set(
    siblingReports.flatMap((other) =>
      [...other.steps, ...(other.chains ?? []).flatMap((c) => c.steps)].flatMap(
        (st) =>
          [
            routeKey(st.action),
            routeKey(st.title ?? ""),
            routeKey(st.symbol ?? ""),
          ].filter(Boolean),
      ),
    ),
  );
  const collidesWithSibling = (phrase: string) => {
    const pk = routeKey(phrase);
    if (!pk) return false;
    return siblingCollisionKeys.some(
      (sk) => pk.includes(sk) || (pk.length >= 2 && sk.includes(pk)),
    );
  };

  const cleanTitle = sanitizeQueryPhrase(report.title);
  const cleanDomain = sanitizeQueryPhrase(report.domain);
  const domainShared = siblingReports.some(
    (other) =>
      routeKey(other.domain) &&
      routeKey(other.domain) === routeKey(report.domain),
  );

  const cleanAliases = uniqueStrings(
    report.aliases.map(sanitizeQueryPhrase),
  ).filter((alias) => alias.length >= 2);
  const allStepCues = uniqueStrings([
    ...report.steps.flatMap((st) => [st.action, st.title, st.symbol, st.when]),
    ...(report.chains ?? []).flatMap((c) =>
      c.steps.flatMap((st) => [st.action, st.title, st.symbol, st.when]),
    ),
  ])
    .map(sanitizeQueryPhrase)
    .filter((phrase) => phrase.length >= 2);
  const uniqueStepCues = allStepCues.filter(
    (phrase) =>
      !collidesWithSibling(phrase) && !siblingStepKeys.has(routeKey(phrase)),
  );
  const uniqueStepCue = uniqueStepCues[0];
  const uniqueChainCues = uniqueStrings(
    (report.chains ?? []).flatMap((c) => [c.name, c.entry, c.condition]),
  )
    .map(sanitizeQueryPhrase)
    .filter((phrase) => phrase.length >= 2 && !collidesWithSibling(phrase));
  const uniqueControlCues = uniqueStrings(
    (report.controls ?? []).flatMap((ctrl) => [ctrl.key, ctrl.condition]),
  )
    .map(sanitizeQueryPhrase)
    .filter((phrase) => phrase.length >= 2 && !collidesWithSibling(phrase));

  const strippedTitle =
    domainShared && cleanDomain
      ? tidyPhrase(
          cleanTitle.replace(new RegExp(escapeRegExp(cleanDomain), "giu"), " "),
        )
      : "";

  let subject = cleanTitle || "this workflow";
  let cue = "";
  let derivedFromStrippedTitle = false;

  if (!cleanTitle || collidesWithSibling(cleanTitle)) {
    const cleanAlias = cleanAliases.find(
      (alias) => !collidesWithSibling(alias),
    );
    if (cleanAlias) {
      subject = cleanAlias;
    } else if (
      strippedTitle.length >= 2 &&
      !collidesWithSibling(strippedTitle)
    ) {
      subject = strippedTitle;
      derivedFromStrippedTitle =
        strippedTitle !== cleanTitle &&
        routeKey(cleanTitle).includes(routeKey(strippedTitle));
      if (
        uniqueStepCue &&
        routeKey(uniqueStepCue) !== routeKey(strippedTitle)
      ) {
        cue = uniqueStepCue;
      }
    } else if (uniqueStepCue) {
      subject = uniqueStepCue;
    } else if (uniqueChainCues[0]) {
      subject = uniqueChainCues[0];
    } else if (uniqueControlCues[0]) {
      subject = uniqueControlCues[0];
    }
  }

  const chains = report.chains ?? [];
  if (chains.length > 1) {
    const chainName = chains
      .map((c) => sanitizeQueryPhrase(c.name))
      .find(
        (name) =>
          name.length >= 2 &&
          !collidesWithSibling(name) &&
          routeKey(name) !== routeKey(subject),
      );
    if (chainName) {
      cue =
        cue && routeKey(cue) !== routeKey(chainName)
          ? `${cue}; ${chainName}`
          : chainName;
    }
  }

  const allReports = [report, ...siblingReports];
  const emptyFiles = new Set<string>();
  const selectForQuery = (candidate: string) =>
    okf.routeScenarios(
      allReports,
      { query: candidate, scenariosOnly: true, trust: "current" },
      emptyFiles,
      false,
    );
  const matchesOnlySelf = (candidate: string) => {
    const selected = selectForQuery(candidate);
    return selected.length === 1 && selected[0]!.path === report.path;
  };
  const matchesSelf = (candidate: string) =>
    selectForQuery(candidate).some((r) => r.path === report.path);
  const wrapQuery = (subj: string, extraCue: string) => {
    const isCjk = CJK_CHAR_RE.test(`${subj} ${extraCue}`);
    if (isCjk) {
      const cuePart = extraCue ? `（${extraCue}）` : "";
      return `${subj}${cuePart}的完整处理流程与关键规则是什么？`;
    }
    const cuePart = extraCue ? ` (${extraCue})` : "";
    return `How should engineers handle ${subj}${cuePart}?`;
  };

  const discriminatingCues = uniqueStrings([
    ...uniqueStepCues,
    ...cleanAliases,
    ...uniqueChainCues,
    ...uniqueControlCues,
    ...allStepCues,
  ]);
  const primarySubjectBase =
    strippedTitle.length >= 2 ? strippedTitle : cleanTitle;

  const candidates = uniqueStrings([
    ...(derivedFromStrippedTitle
      ? [
          cue && routeKey(cleanTitle).includes(routeKey(`${subject} ${cue}`))
            ? `${subject} ${cue}`
            : undefined,
          cue ? wrapQuery(subject, cue) : undefined,
          subject,
          cue ? `${subject} ${cue}` : undefined,
          wrapQuery(subject, ""),
        ]
      : [
          cue ? wrapQuery(subject, cue) : undefined,
          wrapQuery(subject, ""),
          cue ? `${subject} ${cue}` : undefined,
          subject,
        ]),
    ...discriminatingCues.flatMap((extra) => {
      const comboBase =
        primarySubjectBase && routeKey(primarySubjectBase) !== routeKey(extra)
          ? primarySubjectBase
          : undefined;
      return [
        comboBase ? wrapQuery(comboBase, extra) : undefined,
        wrapQuery(extra, ""),
        comboBase ? `${comboBase} ${extra}` : undefined,
        extra,
      ];
    }),
    cleanTitle ? wrapQuery(cleanTitle, cue) : undefined,
    cleanTitle ? wrapQuery(cleanTitle, "") : undefined,
    cleanTitle || undefined,
  ]);

  return (
    candidates.find(matchesOnlySelf) ??
    candidates.find(matchesSelf) ??
    (derivedFromStrippedTitle ? subject : wrapQuery(subject, cue))
  );
}

function buildNeutralBenchmarkPrompt(
  report: S.ScenarioReport,
  targets: readonly LeakageTarget[],
): {
  title: string;
  query: string;
} {
  const hasContent = (value: string) => /[\p{L}\p{N}]{2,}/u.test(value);
  const scrubbedTitle = scrubPhraseForTargets(report.title, targets);
  const scrubbedAlias = report.aliases
    .map((a) => scrubPhraseForTargets(a, targets))
    .find(hasContent);
  const scrubbedStep = uniqueStrings([
    ...report.steps.flatMap((st) => [st.title, st.action]),
    ...(report.chains ?? []).flatMap((c) =>
      c.steps.flatMap((st) => [st.title, st.action]),
    ),
  ])
    .map((p) => scrubPhraseForTargets(p, targets))
    .find(hasContent);
  const scrubbedDomain = scrubPhraseForTargets(report.domain, targets);

  const isCjk = CJK_CHAR_RE.test(
    `${report.title} ${report.domain} ${scrubbedTitle}`,
  );
  const subject = hasContent(scrubbedTitle)
    ? scrubbedTitle
    : scrubbedAlias
      ? scrubbedAlias
      : scrubbedStep
        ? scrubbedStep
        : hasContent(scrubbedDomain)
          ? isCjk
            ? `${scrubbedDomain} 核心业务流程`
            : `${scrubbedDomain} core workflow`
          : isCjk
            ? "当前核心业务流程"
            : "this business workflow";

  const leaks = (text: string) => {
    const nt = normText(text);
    return targets.some((t) => matchesLeakageTarget(nt, t));
  };

  const candidates = isCjk
    ? [
        {
          title: `${subject} 方案规划与核验`.slice(0, 200),
          query: `如何规划并核验「${subject}」相关的变更方案与关键运行约束？`,
        },
        {
          title: `${subject} 变更评估`.slice(0, 200),
          query: `针对「${subject}」开展变更评估时，应重点核查哪些约束与步骤？`,
        },
      ]
    : [
        {
          title: `Plan and verify ${subject}`.slice(0, 200),
          query: `How should an engineer plan and verify changes for ${subject} while preserving invariants?`,
        },
        {
          title: `${subject} operational review`.slice(0, 200),
          query: `What rules and steps govern ${subject}?`,
        },
      ];

  for (const cand of candidates) {
    if (!leaks(cand.title) && !leaks(cand.query)) return cand;
  }

  const fallback = candidates[1]!;
  const fallbackTitle = isCjk ? "业务变更评估" : "Operational review";
  const fallbackQuery = isCjk
    ? "请给出核心业务流程的变更评估步骤。"
    : "Outline the operational procedure.";
  const scrubbedOutTitle = scrubPhraseForTargets(fallback.title, targets);
  const scrubbedOutQuery = scrubPhraseForTargets(fallback.query, targets);
  return {
    title: (scrubbedOutTitle && !leaks(scrubbedOutTitle)
      ? scrubbedOutTitle
      : !leaks(fallbackTitle)
        ? fallbackTitle
        : isCjk
          ? "业务流程评估"
          : "Workflow task"
    ).slice(0, 200),
    query:
      scrubbedOutQuery && !leaks(scrubbedOutQuery)
        ? scrubbedOutQuery
        : !leaks(fallbackQuery)
          ? fallbackQuery
          : isCjk
            ? "请分析该业务流程并提出变更方案。"
            : "Analyze the applicable procedure and propose a safe plan.",
  };
}

function collectReaderVisibleStepPages(
  kbId: string,
  report: S.ScenarioReport,
  currentPageByPath: ReadonlyMap<string, S.OkfPageSummary>,
): string[] {
  const pages: string[] = [];
  const seen = new Set<string>();
  const addStep = (step: S.ScenarioStep) => {
    if (step.refKbId && step.refKbId !== kbId) return;
    if (step.state !== "current") return;
    if (okf.isRawPath(step.page)) return;
    if (!currentPageByPath.has(step.page)) return;
    if (seen.has(step.page)) return;
    seen.add(step.page);
    pages.push(step.page);
  };
  for (const step of report.steps) addStep(step);
  for (const chain of report.chains ?? []) {
    for (const step of chain.steps) addStep(step);
  }
  return pages;
}

function selectVerifiableEvidenceResources(
  report: S.ScenarioReport,
  stepPages: readonly S.OkfPageSummary[],
  snap: u.InMemorySnapshotBackend,
  hasLocalGitRepo: boolean,
): string[] {
  const rawCandidates = uniqueStrings([
    ...report.evidence
      .filter((e) => Boolean(e.currentVersion))
      .map((e) => e.resource),
    ...stepPages.flatMap((p) => p.sources.map((src) => src.resource)),
  ]);

  const out: string[] = [];
  for (const res of rawCandidates) {
    if (out.length >= 3) break;
    const base = res.split("#", 1)[0]?.trim() ?? "";
    const stripped = stripRepoResourcePath(res);
    const isGitScheme = /^(?:repo|github|gitlab|git):\/\//iu.test(res);
    const hasFileExt = /\.[a-z0-9]{1,8}$/iu.test(stripped);
    if (isGitScheme || hasFileExt) {
      const inKbStorage =
        Boolean(stripped) &&
        (snap.getFile(stripped) !== undefined ||
          snap.getFile(base) !== undefined);
      if (inKbStorage || (isGitScheme && hasLocalGitRepo)) {
        out.push(res);
      }
      continue;
    }
    out.push(res);
  }
  return out;
}

function makeSuiteActorLabel(auth: AuthActor): string {
  const p = toPrincipal(auth);
  return (p.email ?? p.userId ?? p.actorName).trim() || "system";
}

function makeAutoEvalPrincipal(kb: S.KnowledgeBase): AuthPrincipal {
  return {
    kind: "system",
    authenticated: true,
    userId: "system:auto-eval",
    actorName: "system:auto-eval",
    systemRole: "user",
    scopedWorkspaceId: kb.workspaceId,
    scopedRole: "admin",
    allowedScopes: ["kb:read", "kb:write"],
    allowedKbIds: [kb.id],
    isGlobalDev: false,
  };
}

class RevisionAdvancedBeforeStartError extends Error {}

async function executeEvalSuiteObject(
  s: KbService,
  auth: AuthActor,
  resolved: Awaited<ReturnType<KbService["requireKbPermission"]>>,
  suite: S.EvalSuite,
  input: Partial<S.RunEvalSuiteInput> | undefined,
  opts: {
    triggeredBy: "manual" | "auto_sync";
    forceExecutionMode?: S.BenchmarkExecutionMode;
    forceSave?: boolean;
    expectedHeadSha?: string;
  },
): Promise<S.EvalSuiteRunResponse> {
  const effectiveKind = input?.kind ?? suite.kind;
  const runRouting = effectiveKind === "routing" || effectiveKind === "both";
  const runBenchmark =
    effectiveKind === "benchmark" || effectiveKind === "both";

  if (runRouting && suite.routingCases.length === 0) {
    throw badRequest(
      `Evaluation suite "${suite.id}" has no routing cases to run.`,
    );
  }
  if (runBenchmark && suite.benchmarkTasks.length === 0) {
    throw badRequest(
      `Evaluation suite "${suite.id}" has no benchmark tasks to run.`,
    );
  }

  if (runBenchmark) {
    const leakage = checkBenchmarkTaskLeakage(suite.benchmarkTasks);
    if ((input?.failOnLeakage ?? true) && !leakage.passed) {
      throw badRequest("Evaluation suite failed leakage check.", {
        findings: leakage.findings,
      });
    }
  }

  const shouldSave = opts.forceSave ?? input?.save ?? true;
  const before = await s.readFreshKbRevision(resolved.kb.id);
  if (opts.expectedHeadSha && before.headSha !== opts.expectedHeadSha) {
    throw new RevisionAdvancedBeforeStartError(
      "KB revision advanced before auto-eval started",
    );
  }
  const evaluatedRevisionSha = before.headSha;

  let routingRun: S.EvaluationRun | undefined;
  if (runRouting) {
    routingRun = await s.runScenarioEvaluationInternal(
      auth,
      resolved.kb.id,
      {
        name: input?.name ?? suite.name,
        cases: suite.routingCases,
        save: shouldSave,
        maxTokens: input?.maxTokens,
      },
      {
        suiteId: suite.id,
        skipSave: true,
        requireWrite: true,
      },
    );
  }

  let benchmarkRun: S.BenchmarkRun | undefined;
  if (runBenchmark) {
    const arms: S.BenchmarkArm[] = input?.arms?.length
      ? [...new Set(input.arms)]
      : [...DEFAULT_BENCHMARK_ARMS];
    const executionMode: S.BenchmarkExecutionMode =
      opts.forceExecutionMode ?? input?.executionMode ?? "auto";
    benchmarkRun = await runBenchmarkImpl(
      s,
      auth,
      resolved.kb.id,
      {
        name: input?.name ?? suite.name,
        datasetVersion: suite.datasetVersion,
        sutVersion: (input?.sutVersion ?? evaluatedRevisionSha).slice(0, 120),
        evaluatorVersion:
          input?.evaluatorVersion ?? EVAL_SUITE_EVALUATOR_VERSION,
        arms,
        executionMode,
        maxTokens: input?.maxTokens,
        save: shouldSave,
        tasks: suite.benchmarkTasks,
      },
      {
        skipSave: true,
        suiteId: suite.id,
      },
    );
  }

  const after = await s.readFreshKbRevision(resolved.kb.id);
  if (
    after.versionTag !== before.versionTag ||
    after.headSha !== before.headSha
  ) {
    throw conflict("评测过程中知识库已更新，请重新运行以使用同一版本");
  }

  if (shouldSave) {
    await s.db.saveEvalSuiteRunsAtomic({ routingRun, benchmarkRun });
    await s._audit(
      auth,
      resolved.kb.workspaceId,
      "eval_suite.run",
      "eval_suite",
      suite.id,
      {
        kbId: resolved.kb.id,
        suiteId: suite.id,
        kind: effectiveKind,
        triggeredBy: opts.triggeredBy,
        evaluatedRevisionSha,
        evaluationRunId: routingRun?.id ?? null,
        benchmarkRunId: benchmarkRun?.id ?? null,
      },
      resolved,
    );
  }

  return S.EvalSuiteRunResponseSchema.parse(
    u.clean({
      suiteId: suite.id,
      suiteDatasetVersion: suite.datasetVersion,
      generatedFromRevisionSha: suite.generatedFromRevisionSha,
      evaluatedRevisionSha,
      triggeredBy: opts.triggeredBy,
      evaluationRunId: shouldSave ? (routingRun?.id ?? null) : null,
      benchmarkRunId: shouldSave ? (benchmarkRun?.id ?? null) : null,
      routingRun,
      benchmarkRun,
    }),
  );
}

export async function generateEvalSuiteImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  rawInput: S.GenerateEvalSuiteInput,
): Promise<S.GenerateEvalSuiteResponse> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const resolved = await s.requireKbPermission(auth, kbId, "page:write");
  const input = S.GenerateEvalSuiteInputSchema.parse(rawInput);

  const before = await s.readFreshKbRevision(resolved.kb.id);
  const kb = before.kb;
  const generatedFromRevisionSha = before.headSha;

  const [docs, sources, snap] = await Promise.all([
    s.listPagesForKb(kb),
    s.db.listDataSources(kb.id),
    s.getKbSnapshotBackend(kb),
  ]);
  const scenarios = await s.scenariosForKb(kb, docs);

  const currentPageByPath = new Map(
    docs
      .filter(
        (p) => S.publicationState(p) === "current" && !okf.isRawPath(p.path),
      )
      .map((p) => [p.path, p]),
  );

  const readyScenarios = scenarios
    .filter(
      (report) =>
        report.state === "ready" && currentPageByPath.has(report.path),
    )
    .sort((a, b) => a.path.localeCompare(b.path));

  if (readyScenarios.length === 0) {
    throw badRequest(
      "No ready business scenarios found in this knowledge base to generate an evaluation suite.",
    );
  }

  const hasLocalGitRepo = sources.some(
    (src) =>
      src.status === "ready" &&
      src.type === "git" &&
      typeof src.metadata.repoRoot === "string" &&
      src.metadata.repoRoot.trim().length > 0,
  );

  const wantRouting = input.kind === "routing" || input.kind === "both";
  const wantBenchmark = input.kind === "benchmark" || input.kind === "both";

  const routingCases: S.ScenarioCase[] = [];
  const benchmarkTasks: S.BenchmarkTaskSpec[] = [];
  const referencedPages = new Set<string>();
  const sourceScenarioPaths = new Set<string>();
  const usedTaskIds = new Set<string>();
  let skippedNoCriteria = 0;
  let skippedLeakage = 0;

  for (let idx = 0; idx < readyScenarios.length; idx += 1) {
    const needMoreRouting = wantRouting && routingCases.length < input.maxCases;
    const needMoreBenchmark =
      wantBenchmark && benchmarkTasks.length < input.maxCases;
    if (!needMoreRouting && !needMoreBenchmark) break;

    const report = readyScenarios[idx]!;
    const siblingReports = readyScenarios.filter(
      (other) => other.path !== report.path,
    );
    const stepPagePaths = collectReaderVisibleStepPages(
      kb.id,
      report,
      currentPageByPath,
    );
    const chosenStepPaths = stepPagePaths.slice(0, 3);
    const chosenStepSummaries = chosenStepPaths
      .map((p) => currentPageByPath.get(p))
      .filter((p): p is S.OkfPageSummary => p !== undefined);
    const stepMarkdowns = chosenStepPaths
      .map((p) => snap.getFile(p))
      .filter((md): md is string => typeof md === "string" && md.length > 0);

    let contributed = false;

    if (needMoreRouting) {
      const chains = report.chains ?? [];
      const query = buildRoutingQuery(report, siblingReports);
      let expectedChains: string[] | undefined;
      if (chains.length === 1) {
        expectedChains = [chains[0]!.id];
      } else if (chains.length > 1) {
        const matchedChains = matchReportChainsForQuery(report, query);
        if (matchedChains.length === 1) {
          expectedChains = matchedChains;
        }
      } else {
        const stepChainIds = [
          ...new Set(
            report.steps.flatMap((st) => (st.chainId ? [st.chainId] : [])),
          ),
        ];
        if (stepChainIds.length > 0) {
          expectedChains = stepChainIds;
        }
      }
      const queryNorm = normText(query);
      const requiredFacts = extractDistinguishingFacts(
        stepMarkdowns,
        [queryNorm],
        1,
      );
      const expectedRepos = deriveReportRepos(report);
      const routingCase: S.ScenarioCase = u.clean({
        query,
        expected: [report.path],
        expectedDomains: [report.domainPath],
        expectedRepos: expectedRepos.length ? expectedRepos : undefined,
        expectedChains,
        requiredPages: chosenStepPaths.length ? chosenStepPaths : undefined,
        requiredFacts: requiredFacts.length ? requiredFacts : undefined,
        strictLevels: true,
      });
      routingCases.push(routingCase);
      contributed = true;
    }

    if (needMoreBenchmark) {
      const requiredPages = chosenStepPaths;
      const requiredControls = uniqueStrings(
        (report.controls ?? []).map((ctrl) => ctrl.key),
      ).slice(0, 3);
      const requiredEvidenceResources = selectVerifiableEvidenceResources(
        report,
        chosenStepSummaries,
        snap,
        hasLocalGitRepo,
      );
      const compatibilityConstraints = uniqueStrings(
        (report.controls ?? []).map((ctrl) => ctrl.condition),
      )
        .filter(
          (cond) =>
            normText(cond).length >= 6 &&
            cond.length <= 240 &&
            !PATH_TOKEN_RE.test(cond),
        )
        .slice(0, 2);

      const protectedTargets = buildTaskLeakageTargets({
        requiredPages,
        requiredControls,
        requiredEvidenceResources,
        compatibilityConstraints,
      });

      const seq = benchmarkTasks.length + 1;
      let taskId = `task-${String(seq).padStart(2, "0")}-${u.sha256Hex(report.path).slice(0, 8)}`;
      let suffix = 1;
      while (usedTaskIds.has(taskId)) {
        taskId = `task-${String(seq).padStart(2, "0")}-${u.sha256Hex(`${report.path}:${suffix}`).slice(0, 8)}`;
        suffix += 1;
      }
      if (
        protectedTargets.some((t) => matchesLeakageTarget(normText(taskId), t))
      ) {
        taskId = `case${seq}x${u.sha256Hex(`${report.path}:${suffix}`).slice(0, 8)}`;
        while (usedTaskIds.has(taskId)) {
          suffix += 1;
          taskId = `case${seq}x${u.sha256Hex(`${report.path}:${suffix}`).slice(0, 8)}`;
        }
      }

      const { title, query } = buildNeutralBenchmarkPrompt(
        report,
        protectedTargets,
      );
      const promptNormTexts = [
        normText(taskId),
        normText(title),
        normText(query),
      ];
      const requiredFacts = extractDistinguishingFacts(
        stepMarkdowns,
        promptNormTexts,
        2,
      );

      const hasSubstantiveCriterion =
        requiredPages.length > 0 ||
        requiredFacts.length > 0 ||
        requiredControls.length > 0 ||
        requiredEvidenceResources.length > 0 ||
        compatibilityConstraints.length > 0;
      if (!hasSubstantiveCriterion) {
        skippedNoCriteria += 1;
      } else {
        const candidateTask: S.BenchmarkTaskSpec = u.clean({
          id: taskId,
          title,
          query,
          sourceScenarioPath: report.path,
          requiredPages: requiredPages.length ? requiredPages : undefined,
          requiredFacts: requiredFacts.length ? requiredFacts : undefined,
          requiredControls: requiredControls.length
            ? requiredControls
            : undefined,
          requiredEvidenceResources: requiredEvidenceResources.length
            ? requiredEvidenceResources
            : undefined,
          compatibilityConstraints: compatibilityConstraints.length
            ? compatibilityConstraints
            : undefined,
        });
        const candidateLeakage = checkBenchmarkTaskLeakage([candidateTask]);
        if (!candidateLeakage.passed) {
          skippedLeakage += 1;
        } else {
          usedTaskIds.add(taskId);
          benchmarkTasks.push(candidateTask);
          contributed = true;
        }
      }
    }

    if (contributed) {
      sourceScenarioPaths.add(report.path);
      referencedPages.add(report.path);
      for (const p of chosenStepPaths) referencedPages.add(p);
    }
  }

  if (wantRouting && input.includeAbstentions && input.abstentionCount > 0) {
    let added = 0;
    for (const candidate of ABSTENTION_QUERY_POOL) {
      if (added >= input.abstentionCount) break;
      const probe = await s.packContext(auth, {
        kbId: kb.id,
        query: candidate,
        scenariosOnly: true,
        trust: "current",
      });
      if ((probe.scenarios?.length ?? 0) === 0 && !probe.budget.truncated) {
        routingCases.push({
          query: candidate,
          expected: [],
          expectedDomains: [],
          expectedRepos: [],
          expectedChains: [],
        });
        added += 1;
      }
    }
  }

  const positiveCount = routingCases.filter(
    (c) => c.expected.length > 0,
  ).length;
  const abstentionCount = routingCases.filter(
    (c) => c.expected.length === 0,
  ).length;

  if (wantRouting && (routingCases.length === 0 || positiveCount === 0)) {
    throw badRequest(
      "Unable to generate positive routing evaluation cases from ready scenarios.",
    );
  }
  if (wantBenchmark && benchmarkTasks.length === 0) {
    throw badRequest(
      skippedLeakage > 0 && skippedNoCriteria === 0
        ? "Generated benchmark tasks failed leakage check."
        : "No ready scenarios with verifiable local ground-truth criteria are available to generate benchmark tasks.",
    );
  }

  const uniqueIds = new Set(benchmarkTasks.map((t) => t.id));
  if (uniqueIds.size !== benchmarkTasks.length) {
    throw badRequest("Generated benchmark task IDs must be unique.");
  }

  const leakageReport = checkBenchmarkTaskLeakage(benchmarkTasks);
  if (!leakageReport.passed) {
    throw badRequest("Generated benchmark tasks failed leakage check.", {
      findings: leakageReport.findings,
    });
  }

  const now = new Date().toISOString();
  const suiteId = u.makeId("suite");
  const shortId = suiteId.slice(-8);
  const shaPrefix = before.headSha.slice(0, 8);
  const datasetVersion = `suite-v1-${shaPrefix}-${shortId}`;
  const name = (
    input.name?.trim() || `${kb.name} ${input.kind} eval (${shaPrefix})`
  ).slice(0, 200);

  const suite = S.EvalSuiteSchema.parse(
    u.clean({
      id: suiteId,
      workspaceId: kb.workspaceId,
      kbId: kb.id,
      name,
      description: input.description?.trim() || undefined,
      kind: input.kind,
      datasetVersion,
      generatedFromRevisionSha,
      routingCases,
      benchmarkTasks,
      positiveCount,
      abstentionCount,
      leakageReport,
      provenance: {
        generatorVersion: EVAL_SUITE_GENERATOR_VERSION,
        generatedFromRevisionSha,
        generatedAt: now,
        sourceScenarioCount: sourceScenarioPaths.size,
        sourcePageCount: referencedPages.size,
        llmEnriched: false,
        generationMode: input.generationMode,
        benchmarkScopeLabel: "context-and-planning" as const,
      },
      createdBy: makeSuiteActorLabel(auth),
      createdAt: now,
    }),
  );

  const after = await s.readFreshKbRevision(kb.id);
  if (
    after.versionTag !== before.versionTag ||
    after.headSha !== before.headSha
  ) {
    throw conflict("生成评测集过程中知识库已更新，请重新生成以使用同一版本");
  }

  const shouldSave = input.save !== false;
  if (shouldSave) {
    await s.db.createEvalSuite(suite);
    await s._audit(
      auth,
      kb.workspaceId,
      "eval_suite.generate",
      "eval_suite",
      suite.id,
      {
        kbId: kb.id,
        kind: suite.kind,
        datasetVersion: suite.datasetVersion,
        generatedFromRevisionSha: suite.generatedFromRevisionSha,
        routingCaseCount: suite.routingCases.length,
        benchmarkTaskCount: suite.benchmarkTasks.length,
        positiveCount: suite.positiveCount,
        abstentionCount: suite.abstentionCount,
        leakagePassed: suite.leakageReport.passed,
      },
      resolved,
    );
  }

  if (!input.runImmediately) {
    return S.GenerateEvalSuiteResponseSchema.parse({
      suite,
      saved: shouldSave,
    });
  }

  const run = await executeEvalSuiteObject(
    s,
    auth,
    resolved,
    suite,
    {
      kind: suite.kind,
      save: shouldSave,
      maxTokens: input.maxTokens,
      arms: input.arms,
      executionMode: input.executionMode,
      failOnLeakage: true,
    },
    {
      triggeredBy: "manual",
      forceSave: shouldSave,
    },
  );

  return S.GenerateEvalSuiteResponseSchema.parse({
    suite,
    saved: shouldSave,
    run,
  });
}

export async function listEvalSuitesImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  query: ParsedPaginationQuery,
): Promise<S.EvalSuiteListResponse> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const { items, total } = await s.db.listEvalSuites(kbId, {
    limit: query.pageSize,
    offset: query.offset,
    sortBy: query.sortBy ?? "createdAt",
    sortOrder: query.sortOrder,
    q: query.q,
  });
  return S.EvalSuiteListResponseSchema.parse({
    items,
    pagination: buildPaginationMeta(total, query.offset, query.pageSize),
  });
}

export async function getEvalSuiteImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  suiteId: string,
): Promise<S.EvalSuite> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  await s.requireKbPermission(auth, kbId, "page:write");
  const suite = await s.db.getEvalSuite(kbId, suiteId);
  if (!suite) {
    throw notFound(
      `Evaluation suite "${suiteId}" not found in knowledge base "${kbId}".`,
    );
  }
  return S.EvalSuiteSchema.parse(suite);
}

export async function deleteEvalSuiteImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  suiteId: string,
): Promise<{ deleted: true; suiteId: string }> {
  const resolved = await s.requireKbPermission(auth, kbId, "page:write");
  const res = await s.db.deleteEvalSuiteIfUnreferenced(resolved.kb.id, suiteId);
  if (res.status === "referenced") {
    throw conflict(
      `Evaluation suite "${suiteId}" is referenced by external sync connection(s) and cannot be deleted until detached.`,
      { suiteId, connectionIds: res.connectionIds ?? [] },
    );
  }
  if (res.status === "not_found") {
    throw notFound(
      `Evaluation suite "${suiteId}" not found in knowledge base "${resolved.kb.id}".`,
    );
  }
  await s._audit(
    auth,
    resolved.kb.workspaceId,
    "eval_suite.delete",
    "eval_suite",
    suiteId,
    { kbId: resolved.kb.id, suiteId },
    resolved,
  );
  return { deleted: true as const, suiteId };
}

export async function runEvalSuiteImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  suiteId: string,
  input?: S.RunEvalSuiteInput,
): Promise<S.EvalSuiteRunResponse> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const resolved = await s.requireKbPermission(auth, kbId, "page:write");
  const suite = await s.db.getEvalSuite(resolved.kb.id, suiteId);
  if (!suite) {
    throw notFound(
      `Evaluation suite "${suiteId}" not found in knowledge base "${resolved.kb.id}".`,
    );
  }
  return executeEvalSuiteObject(s, auth, resolved, suite, input, {
    triggeredBy: "manual",
  });
}

export async function runPostSyncAutoEvalImpl(
  s: KbService,
  kbId: string,
  suiteId: string,
  opts: { expectedHeadSha?: string } = {},
): Promise<PostSyncAutoEvalResult> {
  try {
    const kb = await s.db.getKnowledgeBase(kbId);
    if (!kb) {
      return {
        status: "skipped",
        detail: "Knowledge base not found",
      };
    }
    const suite = await s.db.getEvalSuite(kb.id, suiteId);
    if (!suite) {
      return {
        status: "skipped",
        detail: "Configured auto-eval suite not found",
      };
    }
    if (opts.expectedHeadSha) {
      const currentHead =
        (
          await s.storageManager
            .getKbStorage(kb.id)
            .getHeadSha()
            .catch(() => null)
        )?.trim() ?? "";
      if (currentHead !== opts.expectedHeadSha) {
        return {
          status: "skipped",
          detail: "KB revision advanced before auto-eval started",
        };
      }
    }

    const systemAuth = makeAutoEvalPrincipal(kb);
    await s.requireKbPermission(systemAuth, kb.id, "kb:read");
    const resolved = await s.requireKbPermission(
      systemAuth,
      kb.id,
      "page:write",
    );

    const runRes = await executeEvalSuiteObject(
      s,
      systemAuth,
      resolved,
      suite,
      {
        kind: suite.kind,
        save: true,
        executionMode: "deterministic-sim",
        failOnLeakage: true,
      },
      {
        triggeredBy: "auto_sync",
        forceExecutionMode: "deterministic-sim",
        forceSave: true,
        expectedHeadSha: opts.expectedHeadSha,
      },
    );

    const parts: string[] = [
      `Completed auto-eval suite "${suite.name}" (${suite.datasetVersion}) at revision ${runRes.evaluatedRevisionSha.slice(0, 8)}`,
    ];
    if (runRes.routingRun) {
      parts.push(
        `routing ${runRes.routingRun.scores.passed}/${runRes.routingRun.scores.total}`,
      );
    }
    if (runRes.benchmarkRun) {
      parts.push(`benchmark ${runRes.benchmarkRun.totalTasks} tasks`);
    }
    return {
      status: "completed",
      detail: parts.join(" · "),
      evaluatedRevisionSha: runRes.evaluatedRevisionSha,
      evaluationRunId: runRes.evaluationRunId ?? null,
      benchmarkRunId: runRes.benchmarkRunId ?? null,
    };
  } catch (err) {
    if (err instanceof RevisionAdvancedBeforeStartError) {
      return {
        status: "skipped",
        detail: err.message,
      };
    }
    return {
      status: "failed",
      detail: errorMessage(err),
    };
  }
}
