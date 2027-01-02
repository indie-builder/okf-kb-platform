import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { buildPaginationMeta } from "../../lib/pagination.js";
import { notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import * as u from "./text-utils.js";
import { type AuthActor, requesterId } from "./types.js";

const MAX_EVIDENCE_READS = 12;

const NEGATION_RE =
  /\b(?:not|never|no|none|disabled|false|off|disallowed|forbidden|cannot|can't|won't|doesn't|does not|do not|don't|without|skip|skips|skipped|blocked|denied|inactive)\b|(?:不|未|无|禁止|关闭|禁用|取消|否|不会|不能|不可|不触发|不执行|不启用|失效)/iu;

const OVERRIDE_CUE_RE =
  /\b(?:contradict\w*|conflict\w*|instead|actually|contrary|deprecated|removed|replaced)\b|(?:不再|相反|改为|并非|实际为|冲突)/iu;

const ANTONYM_PAIRS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\benabled?\b|开启|启用/iu, /\bdisabled?\b|关闭|禁用/iu],
  [/\btrue\b/iu, /\bfalse\b/iu],
  [/\bsync(?:hronous(?:ly)?)?\b|同步/iu, /\basync(?:hronous(?:ly)?)?\b|异步/iu],
  [
    /\ballow(?:ed|s)?\b|允许/iu,
    /\b(?:deny|denied|block(?:ed|s)?|forbid(?:den)?)\b|禁止|拒绝/iu,
  ],
  [/\bactive\b|生效/iu, /\binactive\b|失效|不生效/iu],
  [
    /\b(?:must|required|mandatory)\b|必须/iu,
    /\b(?:optional|forbidden)\b|可选|禁止/iu,
  ],
  [
    /\b(?:success|succeed(?:ed|s)?)\b|成功/iu,
    /\b(?:fail(?:ed|s|ure)?)\b|失败/iu,
  ],
];

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "when",
  "does",
  "will",
  "are",
  "was",
  "were",
  "has",
  "have",
  "had",
  "not",
  "never",
  "only",
  "none",
  "true",
  "false",
  "enabled",
  "enable",
  "disabled",
  "disable",
  "active",
  "inactive",
  "sync",
  "async",
  "synchronous",
  "asynchronous",
  "synchronously",
  "asynchronously",
  "allow",
  "allowed",
  "allows",
  "deny",
  "denied",
  "block",
  "blocked",
  "forbid",
  "forbidden",
  "instead",
  "actually",
  "must",
  "required",
  "mandatory",
  "optional",
  "开启",
  "启用",
  "关闭",
  "禁用",
  "同步",
  "异步",
  "允许",
  "禁止",
  "拒绝",
  "生效",
  "失效",
  "不会",
  "不能",
  "不可",
  "不再",
  "相反",
  "改为",
  "并非",
]);

const normText = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

const normResource = (value?: string) =>
  value?.trim() ? okf.sourceKey(value.trim()).toLowerCase() : "";

const extractNumbers = (value: string) => [
  ...new Set(value.match(/(?<![A-Za-z0-9_.])\d+(?:\.\d+)?/gu) ?? []),
];

const extractTopicTokens = (value: string) => {
  const tokens = okf
    .tokenizeOkfBm25(value)
    .filter(
      (t) =>
        t.length >= 2 &&
        !STOP_WORDS.has(t) &&
        !/^\d+(?:\.\d+)?[a-z%]*$/u.test(t),
    );
  return new Set(tokens);
};

function shareTopic(a: string, b: string) {
  const ta = extractTopicTokens(a);
  const tb = extractTopicTokens(b);
  if (!ta.size || !tb.size) return false;
  let shared = 0;
  for (const tok of ta) if (tb.has(tok)) shared += 1;
  const minSize = Math.min(ta.size, tb.size);
  return minSize === 1 ? shared === 1 : shared >= 2 && shared / minSize >= 0.5;
}

function statementsConflict(a: string, b: string) {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb || na === nb) return false;

  const hasOverlap = shareTopic(na, nb);
  const negA = NEGATION_RE.test(na);
  const negB = NEGATION_RE.test(nb);
  if (negA !== negB && hasOverlap) return true;

  for (const [left, right] of ANTONYM_PAIRS) {
    if (
      ((left.test(na) && right.test(nb)) ||
        (right.test(na) && left.test(nb))) &&
      hasOverlap
    )
      return true;
  }

  const numsA = extractNumbers(na);
  const numsB = extractNumbers(nb);
  if (numsA.length && numsB.length && hasOverlap) {
    const setA = new Set(numsA);
    const sameNumbers =
      numsA.length === numsB.length && numsB.every((num) => setA.has(num));
    if (!sameNumbers) return true;
  }

  if (OVERRIDE_CUE_RE.test(nb) && hasOverlap) return true;
  return false;
}

function factsShareScope(
  existing: S.VerificationFact,
  incoming: {
    chainId?: string;
    resource?: string;
    environment?: string;
  },
) {
  if (
    existing.environment &&
    incoming.environment &&
    existing.environment.toLowerCase() !== incoming.environment.toLowerCase()
  )
    return false;
  const sameChain = Boolean(
    existing.chainId &&
    incoming.chainId &&
    existing.chainId.toLowerCase() === incoming.chainId.toLowerCase(),
  );
  const resA = normResource(existing.resource);
  const resB = normResource(incoming.resource);
  const sameResource = Boolean(resA && resB && resA === resB);
  return sameChain || sameResource;
}

export async function openVerificationLedgerImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.OpenLedgerInput,
): Promise<S.VerificationLedger> {
  const { kb } = await s.requireKbPermission(auth, kbId, "kb:read");
  const taskKey = input.taskKey.trim();
  const scenarioPath = input.scenarioPath
    ? u.normalizePagePath(input.scenarioPath)
    : undefined;
  const environment = input.environment?.trim() || undefined;
  return s.db.openVerificationLedgerAtomic(
    kb.id,
    taskKey,
    () => {
      const now = new Date().toISOString();
      return u.clean({
        id: u.makeId("ldg"),
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        taskKey,
        scenarioPath,
        environment,
        status: "open" as const,
        actor: requesterId(auth),
        visitedScenarios: [],
        visitedResources: [],
        confirmedFacts: [],
        unconfirmedLeads: [],
        excludedPaths: [],
        contradictions: [],
        uncoveredScope: [],
        gapRequestIds: [],
        stopRecommended: false,
        createdAt: now,
        updatedAt: now,
      });
    },
    (existing) => {
      const nextScenarioPath = scenarioPath ?? existing.scenarioPath;
      const nextEnvironment = environment ?? existing.environment;
      if (
        nextScenarioPath === existing.scenarioPath &&
        nextEnvironment === existing.environment
      )
        return null;
      return u.clean({
        ...existing,
        scenarioPath: nextScenarioPath,
        environment: nextEnvironment,
        updatedAt: u.nextUpdatedAt(existing.updatedAt),
      });
    },
  );
}

export async function getVerificationLedgerImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  ledgerId: string,
): Promise<S.VerificationLedger> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const ledger = await s.db.getVerificationLedger(kbId, ledgerId);
  if (!ledger) throw notFound(`Verification ledger "${ledgerId}" not found.`);
  return ledger;
}

export async function listVerificationLedgersImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  query: {
    page?: number;
    pageSize?: number;
    offset?: number;
    q?: string;
    status?: S.VerificationLedgerStatus;
    taskKey?: string;
    scenarioPath?: string;
  } = {},
): Promise<S.LedgerListResponse> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize ?? 20)));
  const offset =
    query.offset !== undefined
      ? Math.max(0, Math.trunc(query.offset))
      : (Math.max(1, Math.trunc(query.page ?? 1)) - 1) * pageSize;
  const { items, total } = await s.db.listVerificationLedgers(
    kbId,
    u.clean({
      limit: pageSize,
      offset,
      q: query.q,
      status: query.status,
      taskKey: query.taskKey,
      scenarioPath: query.scenarioPath,
    }),
  );
  return {
    items,
    pagination: buildPaginationMeta(total, offset, pageSize),
  };
}

export async function recordLedgerEventImpl(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  ledgerId: string,
  input: S.RecordLedgerEventInput,
): Promise<S.LedgerEventResponse> {
  await s.requireKbPermission(auth, kbId, "kb:read");
  let preCreatedRequestId: string | undefined;
  if (input.op === "report_gap") {
    const initial = await s.db.getVerificationLedger(kbId, ledgerId);
    if (!initial)
      throw notFound(`Verification ledger "${ledgerId}" not found.`);
    const scope = input.scope?.trim() || undefined;
    const questionParts = [input.question.trim()];
    if (scope && !input.question.includes(scope))
      questionParts.push(`[scope: ${scope}]`);
    if (initial.scenarioPath && !input.question.includes(initial.scenarioPath))
      questionParts.push(`[scenario: ${initial.scenarioPath}]`);
    const { request } = await s.submitKnowledgeRequest(
      auth,
      kbId,
      questionParts.join(" ").slice(0, 2000),
    );
    preCreatedRequestId = request.id;
  }

  const out = await s.db.updateVerificationLedgerAtomic(
    kbId,
    ledgerId,
    (current) => {
      const now = u.nextUpdatedAt(current.updatedAt);
      const visitedScenarios = [...current.visitedScenarios];
      const visitedResources = [...current.visitedResources];
      const confirmedFacts = current.confirmedFacts.map((f) => ({ ...f }));
      let unconfirmedLeads = current.unconfirmedLeads.map((f) => ({ ...f }));
      const excludedPaths = current.excludedPaths.map((p) => ({ ...p }));
      const contradictions = current.contradictions.map((c) => ({ ...c }));
      const uncoveredScope = [...current.uncoveredScope];
      const gapRequestIds = [...current.gapRequestIds];
      let status = current.status;
      let stopRecommended = current.stopRecommended;
      let stopReason = current.stopReason;
      let deduplicated = false;
      const createdRequestId = preCreatedRequestId;

      const appendContradiction = (entry: {
        id?: string;
        claimA: string;
        claimB: string;
        resourceA?: string;
        resourceB?: string;
        resolutionStatus?: S.LedgerContradictionStatus;
      }) => {
        const pairA = normText(entry.claimA);
        const pairB = normText(entry.claimB);
        const dup = contradictions.find(
          (c) =>
            (entry.id && c.id === entry.id) ||
            (normText(c.claimA) === pairA && normText(c.claimB) === pairB) ||
            (normText(c.claimA) === pairB && normText(c.claimB) === pairA),
        );
        if (dup) {
          if (entry.resolutionStatus)
            dup.resolutionStatus = entry.resolutionStatus;
          if (entry.resourceA) dup.resourceA = entry.resourceA;
          if (entry.resourceB) dup.resourceB = entry.resourceB;
          return true;
        }
        contradictions.push(
          u.clean({
            id: entry.id ?? u.makeId("ctr"),
            claimA: entry.claimA,
            claimB: entry.claimB,
            resourceA: entry.resourceA,
            resourceB: entry.resourceB,
            resolutionStatus: entry.resolutionStatus ?? "open",
          }),
        );
        return false;
      };

      switch (input.op) {
        case "mark_visited": {
          const target = input.target.trim();
          const bucket =
            input.targetKind === "scenario"
              ? visitedScenarios
              : visitedResources;
          if (bucket.includes(target)) {
            deduplicated = true;
            if (
              current.stopReason?.startsWith("Duplicate visit") ||
              visitedResources.length >= MAX_EVIDENCE_READS
            ) {
              stopRecommended = true;
              stopReason = `Repeated duplicate visit to ${input.targetKind} "${target}".`;
            } else if (!stopReason) {
              stopReason = `Duplicate visit skipped for ${input.targetKind} "${target}".`;
            }
          } else {
            bucket.push(target);
            if (visitedResources.length >= MAX_EVIDENCE_READS) {
              stopRecommended = true;
              stopReason = `Evidence read cap reached (${MAX_EVIDENCE_READS}).`;
            }
          }
          break;
        }

        case "confirm_fact":
        case "add_lead": {
          const statement = input.statement.trim();
          const chainId = input.chainId?.trim() || undefined;
          const resource = input.resource?.trim() || undefined;
          const revision = input.revision?.trim() || undefined;
          const lineRange = input.lineRange?.trim() || undefined;
          const environment =
            input.environment?.trim() || current.environment || undefined;
          const isConfirm = input.op === "confirm_fact";
          const list = isConfirm ? confirmedFacts : unconfirmedLeads;
          const normalizedStmt = normText(statement);
          const matchIdx = list.findIndex(
            (f) =>
              (input.id && f.id === input.id) ||
              (normText(f.statement) === normalizedStmt &&
                (f.chainId ?? "") === (chainId ?? "") &&
                normResource(f.resource) === normResource(resource)),
          );
          const existingEntry = matchIdx >= 0 ? list[matchIdx] : undefined;
          const entryId =
            input.id?.trim() || existingEntry?.id || u.makeId("fct");

          const conflicting = confirmedFacts.filter(
            (f) =>
              f.id !== entryId &&
              factsShareScope(f, { chainId, resource, environment }) &&
              statementsConflict(f.statement, statement),
          );
          const nextFactStatus: S.VerificationFactStatus = conflicting.length
            ? "contradicted"
            : isConfirm
              ? "confirmed"
              : "unconfirmed_lead";

          const nextFact: S.VerificationFact = u.clean({
            id: entryId,
            statement,
            chainId,
            resource,
            revision,
            lineRange,
            environment,
            status: nextFactStatus,
            verifiedAt: now,
          });

          if (matchIdx >= 0) {
            if (
              normText(existingEntry!.statement) === normalizedStmt &&
              existingEntry!.revision === revision &&
              existingEntry!.lineRange === lineRange &&
              existingEntry!.status === nextFactStatus
            ) {
              deduplicated = true;
            }
            list[matchIdx] = nextFact;
          } else {
            list.push(nextFact);
          }

          if (isConfirm) {
            unconfirmedLeads = unconfirmedLeads.filter(
              (l) =>
                l.id !== entryId && normText(l.statement) !== normalizedStmt,
            );
          }

          if (conflicting.length) {
            for (const prior of conflicting) {
              prior.status = "contradicted";
              appendContradiction({
                claimA: prior.statement,
                claimB: statement,
                resourceA: prior.resource,
                resourceB: resource,
                resolutionStatus: "open",
              });
            }
            stopRecommended = true;
            stopReason = `Contradiction detected against confirmed fact on ${chainId ?? resource ?? "task"}: "${conflicting[0]!.statement}" vs "${statement}".`;
          }
          break;
        }

        case "exclude_path": {
          const entry: S.ExcludedPath = u.clean({
            chainId: input.chainId?.trim() || undefined,
            path: input.path?.trim() || undefined,
            reason: input.reason.trim(),
            evidenceRef: input.evidenceRef?.trim() || undefined,
          });
          const existing = excludedPaths.find(
            (p) =>
              (p.chainId ?? "") === (entry.chainId ?? "") &&
              (p.path ?? "") === (entry.path ?? "") &&
              normText(p.reason) === normText(entry.reason),
          );
          if (existing) {
            deduplicated = true;
            if (entry.evidenceRef) existing.evidenceRef = entry.evidenceRef;
          } else {
            excludedPaths.push(entry);
          }
          break;
        }

        case "record_contradiction": {
          const claimA = input.claimA.trim();
          const claimB = input.claimB.trim();
          const resourceA = input.resourceA?.trim() || undefined;
          const resourceB = input.resourceB?.trim() || undefined;
          deduplicated = appendContradiction({
            id: input.id?.trim() || undefined,
            claimA,
            claimB,
            resourceA,
            resourceB,
            resolutionStatus: input.resolutionStatus ?? "open",
          });
          const normA = normText(claimA);
          const normB = normText(claimB);
          for (const fact of [...confirmedFacts, ...unconfirmedLeads]) {
            const nf = normText(fact.statement);
            if (nf === normA || nf === normB) fact.status = "contradicted";
          }
          stopRecommended = true;
          stopReason = `Contradiction recorded: "${claimA}" vs "${claimB}".`;
          status = "blocked";
          break;
        }

        case "add_uncovered": {
          const scope = input.scope.trim();
          if (
            uncoveredScope.some((item) => normText(item) === normText(scope))
          ) {
            deduplicated = true;
          } else {
            uncoveredScope.push(scope);
          }
          break;
        }

        case "report_gap": {
          const scope = input.scope?.trim() || undefined;
          if (
            scope &&
            !uncoveredScope.some((item) => normText(item) === normText(scope))
          ) {
            uncoveredScope.push(scope);
          }
          if (createdRequestId && !gapRequestIds.includes(createdRequestId)) {
            gapRequestIds.push(createdRequestId);
          }
          status = "gap_reported";
          break;
        }

        case "finalize": {
          const hasOpenContradictions = contradictions.some(
            (c) => c.resolutionStatus === "open",
          );
          const hasUncovered = uncoveredScope.length > 0;
          if (
            input.status === "blocked" ||
            hasOpenContradictions ||
            hasUncovered
          ) {
            status = "blocked";
            stopRecommended = true;
            stopReason =
              input.note?.trim() ||
              stopReason ||
              (hasOpenContradictions
                ? "Finalized as blocked due to open contradictions."
                : hasUncovered
                  ? "Finalized as blocked due to uncovered scope."
                  : "Finalized as blocked.");
          } else {
            status = "verified";
            if (input.note?.trim() && !stopReason)
              stopReason = input.note.trim();
          }
          break;
        }
      }

      const ledger: S.VerificationLedger = u.clean({
        ...current,
        status,
        visitedScenarios,
        visitedResources,
        confirmedFacts,
        unconfirmedLeads,
        excludedPaths,
        contradictions,
        uncoveredScope,
        gapRequestIds,
        stopRecommended,
        stopReason,
        updatedAt: now,
      });
      return {
        ledger,
        result: u.clean({
          ledger,
          deduplicated,
          stopRecommended,
          createdRequestId,
        }),
      };
    },
  );
  if (!out) throw notFound(`Verification ledger "${ledgerId}" not found.`);
  return out;
}
