import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import {
  API_KEY_SCOPES,
  EVAL_SUITE_KINDS,
  PROVISION_RUN_STATUSES,
  PROVISION_STAGE_STATUSES,
  USAGE_EVENT_KINDS,
} from "@okf-kb/shared";
import type * as T from "./types.js";

export type SqlParam = string | number | boolean | null;
export type DbRow = Record<string, unknown>;

export interface SqlExec {
  all<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R[]>;
  one<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R | null>;
  run(sql: string, params?: readonly SqlParam[]): Promise<void>;
}

interface ReadSpec {
  str?: string;
  nulStr?: string;
  optStr?: string;
  truthyStr?: string;
  num?: string;
  nulNum?: string;
  optNum?: string;
  bool?: string;
}

const VALID_SCOPES = new Set<string>(API_KEY_SCOPES);
export const toSnake = (k: string) =>
  k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const s = (r: DbRow, k: string) => String(r[k] ?? "");
const ns = (r: DbRow, k: string) => (r[k] == null ? null : String(r[k]));
const n = (r: DbRow, k: string) => Number(r[k] ?? 0);
const b = (r: DbRow, k: string) => r[k] === true;
const toProfile = (v: string | null): S.EffectiveQaProfile | null =>
  v === "code" || v === "docs" || v === "cross-kb" ? v : null;

function readRow<R>(r: DbRow, spec: ReadSpec, extra?: DbRow): R {
  const out: DbRow = {};
  const split = (v?: string) => (v ? v.split(" ") : []);
  for (const k of split(spec.str)) out[k] = s(r, toSnake(k));
  for (const k of split(spec.nulStr)) out[k] = ns(r, toSnake(k));
  for (const k of split(spec.optStr)) {
    const col = toSnake(k);
    if (r[col] != null) out[k] = String(r[col]);
  }
  for (const k of split(spec.truthyStr)) {
    const col = toSnake(k);
    if (r[col]) out[k] = String(r[col]);
  }
  for (const k of split(spec.num)) out[k] = n(r, toSnake(k));
  for (const k of split(spec.nulNum)) {
    const col = toSnake(k);
    out[k] = r[col] == null ? null : Number(r[col]);
  }
  for (const k of split(spec.optNum)) {
    const col = toSnake(k);
    if (r[col] != null) out[k] = Number(r[col]);
  }
  for (const k of split(spec.bool)) out[k] = b(r, toSnake(k));
  if (extra) Object.assign(out, extra);
  return out as R;
}

export const parseJsonValue = <V>(value: unknown): V | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as V;
    } catch {
      return undefined;
    }
  }
  return value as V;
};

export const asRecord = (value: unknown): Record<string, unknown> => {
  const p = parseJsonValue<unknown>(value);
  return typeof p === "object" && p !== null && !Array.isArray(p)
    ? (p as Record<string, unknown>)
    : {};
};

export const asStringArray = (value: unknown): string[] => {
  const p = parseJsonValue<unknown>(value);
  return Array.isArray(p)
    ? p.filter((x): x is string => typeof x === "string")
    : [];
};

export const escapeLike = (v: string): string =>
  v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

export const clampLimit = (limit: number | undefined, fallback = 50): number =>
  Math.max(1, Math.min(200, Math.trunc(limit ?? fallback)));

export const clampOffset = (offset: number | undefined): number =>
  Math.max(0, Math.trunc(offset ?? 0));

export const pickDefined = <O extends object>(obj: O): Partial<O> => {
  const out: DbRow = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<O>;
};

export const unprefix = (r: DbRow, prefix: string): DbRow => {
  const out: DbRow = {};
  for (const [k, v] of Object.entries(r)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  return out;
};

export const buildSearchNeedles = (
  rawQuery: string,
  terms: readonly string[],
  lower = false,
): string[] => {
  const norm = (v: string) => (lower ? v.trim().toLowerCase() : v.trim());
  return Array.from(new Set([norm(rawQuery), ...terms.map(norm)]))
    .filter((v) => v.length > 0)
    .slice(0, 12);
};

export const computeSourcesDigest = (rows: readonly DbRow[]): string =>
  rows.length === 0
    ? "empty"
    : new Bun.CryptoHasher("sha256")
        .update(
          rows
            .map(
              (r) =>
                `${s(r, "id")}:${ns(r, "content_hash") ?? ""}:${s(r, "updated_at")}`,
            )
            .join("|"),
        )
        .digest("hex")
        .slice(0, 16);

export const mapWorkspace = (r: DbRow): S.Workspace =>
  readRow(r, {
    str: "id slug name createdAt updatedAt",
    optStr: "description",
  });

export const mapUser = (r: DbRow): T.StoredUserRecord => ({
  user: readRow(r, {
    str: "id email name systemRole status createdAt updatedAt",
    optStr: "avatarUrl lastLoginAt",
  }),
  passwordHash: ns(r, "password_hash"),
});

export const mapSession = (r: DbRow): T.StoredSessionRecord =>
  readRow(r, {
    str: "id userId tokenHash clientType expiresAt lastSeenAt createdAt",
    nulStr: "userAgent ipAddress revokedAt",
  });

export const mapInvitation = (r: DbRow): T.StoredWorkspaceInvitationRecord => ({
  invitation: readRow(r, {
    str: "id workspaceId email role expiresAt createdAt",
    optStr: "invitedByUserId acceptedAt revokedAt",
  }),
  tokenHash: s(r, "token_hash"),
});

export const mapWorkspaceMember = (r: DbRow): S.WorkspaceMember => {
  const name = ns(r, "user_name") ?? ns(r, "name");
  return readRow(
    r,
    { str: "id workspaceId userId role createdAt updatedAt" },
    {
      email: ns(r, "user_email") ?? s(r, "email"),
      ...(name !== null ? { name } : {}),
    },
  );
};

export const mapApiKey = (r: DbRow): T.StoredApiKeyRecord => {
  const rawScopes = parseJsonValue<unknown>(r.scopes_json);
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter(
        (x): x is S.ApiKeyScope => typeof x === "string" && VALID_SCOPES.has(x),
      )
    : undefined;
  const rawKbs = parseJsonValue<unknown>(r.allowed_kb_ids_json);
  const allowedKbIds = Array.isArray(rawKbs)
    ? rawKbs.filter((x): x is string => typeof x === "string")
    : undefined;
  return {
    apiKey: readRow(
      r,
      {
        str: "id workspaceId name prefix role createdAt",
        truthyStr: "createdByUserId lastUsedAt expiresAt revokedAt",
      },
      {
        ...(scopes ? { scopes } : {}),
        ...(allowedKbIds ? { allowedKbIds } : {}),
      },
    ),
    keyHash: s(r, "key_hash"),
    isGlobalDevKey: b(r, "is_global_dev_key"),
  };
};

export const mapKnowledgeBase = (r: DbRow): S.KnowledgeBase => {
  const qaConfig = parseJsonValue<S.KbQaConfig>(r.qa_config_json);
  return readRow(
    r,
    {
      str: "id workspaceId slug name mode language createdAt updatedAt",
      optStr: "description",
      truthyStr: "storagePath gitBranch",
      num: "pageCount",
      bool: "protectStablePages",
    },
    qaConfig ? { qaConfig } : undefined,
  );
};

export const mapDataSource = (r: DbRow): S.DataSource => {
  const metadata = { ...asRecord(r.metadata_json) };
  if (r.external_connection_id && !metadata.externalConnectionId) {
    metadata.externalConnectionId = s(r, "external_connection_id");
  }
  if (r.external_uri && !metadata.externalUri) {
    metadata.externalUri = s(r, "external_uri");
  }
  return readRow(
    r,
    {
      str: "id kbId type name status createdAt updatedAt",
      truthyStr: "uri contentHash lastSyncedAt error",
    },
    { config: asRecord(r.config_json), metadata },
  );
};

export const mapSourceChunk = (r: DbRow): T.SourceChunkRecord =>
  readRow(
    r,
    { str: "id sourceId kbId content", num: "chunkIndex" },
    { metadata: asRecord(r.metadata_json) },
  );

export const mapChunkHit = (r: DbRow, minScore = 0): T.IndexedSourceChunkHit =>
  readRow(
    r,
    {
      str: "chunkId kbId workspaceId sourceId sourceName content",
      truthyStr: "sourceUri",
      num: "chunkIndex",
    },
    { score: minScore > 0 ? Math.max(minScore, n(r, "score")) : n(r, "score") },
  );

export const mapCompileJob = (r: DbRow): S.CompileJob =>
  readRow(r, {
    str: "id kbId workspaceId type status createdAt updatedAt",
    num: "progress",
    optNum: "totalPages completedPages",
    truthyStr: "currentStep message error startedAt finishedAt",
  });

export const mapAuditLog = (r: DbRow): T.AuditLogRecord =>
  readRow(
    r,
    {
      str: "id workspaceId authType actorRole action resourceType createdAt",
      nulStr: "actorKeyId actorUserId actorEmail resourceId requestId traceId",
    },
    { metadata: asRecord(r.metadata_json) },
  );

export const mapKbRun = (r: DbRow): T.KbRunRecord => {
  const prov = parseJsonValue<unknown>(r.initial_provenance_json);
  const st = s(r, "status");
  return readRow(
    r,
    {
      str: "id kbId workspaceId language createdAt updatedAt",
      truthyStr: "summary finishedAt",
    },
    {
      mode: s(r, "mode") === "incremental" ? "incremental" : "full",
      status: st === "finished" || st === "aborted" ? st : "active",
      initialProvenance: Array.isArray(prov)
        ? (prov as PersistedGeneratedProvenanceSnapshot)
        : [],
      plan: parseJsonValue<T.KbRunPlan>(r.plan_json) ?? null,
      completedPages: asStringArray(r.completed_pages_json),
    },
  );
};

export const mapSyncConnection = (r: DbRow): T.StoredSyncConnection =>
  readRow(
    r,
    {
      str: "id workspaceId kbId name type status syncMode encryptedConfig createdAt updatedAt",
      nulStr:
        "sourceIdentityKey syncSchedule autoEvalSuiteId lastSyncAt lastSyncStatus errorMessage",
      num: "pendingResyncSeq",
      bool: "autoCompile autoGenerateScenarios syncDeletions pendingResync needsCompile needsReconcile",
    },
    {
      lastSyncCursor: r.last_sync_cursor_json
        ? asRecord(r.last_sync_cursor_json)
        : null,
      lastSyncSummary: r.last_sync_summary_json
        ? asRecord(r.last_sync_summary_json)
        : null,
    },
  );

const toProvisionStage = (value: unknown): S.ProvisionStage => {
  const rec = asRecord(value);
  const st = typeof rec.status === "string" ? rec.status : "";
  return {
    status: (PROVISION_STAGE_STATUSES as readonly string[]).includes(st)
      ? (st as S.ProvisionStageStatus)
      : "pending",
    startedAt: typeof rec.startedAt === "string" ? rec.startedAt : null,
    finishedAt: typeof rec.finishedAt === "string" ? rec.finishedAt : null,
    detail: typeof rec.detail === "string" ? rec.detail : null,
    error: typeof rec.error === "string" ? rec.error : null,
  };
};

export const mapProvisioningOperation = (r: DbRow): S.ProvisioningOperation => {
  const st = s(r, "status");
  const rawStages = asRecord(r.stages_json);
  return readRow(
    r,
    {
      str: "id workspaceId kbId connectionId sourceIdentityKey connectorType createdAt updatedAt",
      nulStr:
        "syncRunId compileJobId evaluatedRevisionSha evalEvaluationRunId evalBenchmarkRunId errorMessage traceId finishedAt",
      num: "generatedDomainCount generatedScenarioCount proposalCount",
      bool: "reusedKb reusedConnection",
    },
    {
      status: (PROVISION_RUN_STATUSES as readonly string[]).includes(st)
        ? (st as S.ProvisionRunStatus)
        : "queued",
      stages: {
        sync: toProvisionStage(rawStages.sync),
        compile: toProvisionStage(rawStages.compile),
        scenarios: toProvisionStage(rawStages.scenarios),
        ...(rawStages.eval !== undefined && rawStages.eval !== null
          ? { eval: toProvisionStage(rawStages.eval) }
          : {}),
      },
    },
  );
};

export const mapSyncRunLog = (r: DbRow): S.SyncRunLog =>
  readRow(r, {
    str: "id connectionId kbId workspaceId status trigger syncMode startedAt",
    num: "itemsAdded itemsUpdated itemsDeleted itemsSkipped driftIssueCount",
    nulStr: "compileJobId errorMessage traceId finishedAt",
  });

export const mapChatSession = (r: DbRow): S.ChatSession =>
  readRow(
    r,
    {
      str: "id workspaceId title createdAt updatedAt",
      nulStr: "actorKeyId actorUserId shareExpiresAt lastMessageAt",
      num: "messageCount",
      bool: "pinned",
    },
    {
      hasShareLink: Boolean(ns(r, "share_token_hash")),
      shareToken: null,
      kbIds: asStringArray(r.kb_ids_json),
      activeProfile: toProfile(ns(r, "active_profile")) ?? "cross-kb",
    },
  );

export const mapChatMessage = (r: DbRow): S.ChatMessage => {
  const parts = parseJsonValue<unknown>(r.parts_json);
  const citations = parseJsonValue<unknown>(r.citations_json);
  const mode = ns(r, "mode");
  return readRow(
    r,
    {
      str: "id sessionId role plainText createdAt",
      nulStr: "parentMessageId traceId",
      nulNum: "inputTokens outputTokens latencyMs ttftMs",
      bool: "aborted",
    },
    {
      parts: Array.isArray(parts) ? parts : [],
      mode:
        mode === "claude-agent-sdk" || mode === "extractive-fallback"
          ? mode
          : null,
      profileUsed: toProfile(ns(r, "profile_used")),
      citations: Array.isArray(citations) ? citations : [],
    },
  );
};

export const mapChatFeedback = (r: DbRow): S.ChatFeedback => {
  const tags = parseJsonValue<unknown>(r.tags_json);
  return readRow(
    r,
    {
      str: "id workspaceId sessionId messageId rating governanceStatus createdAt updatedAt",
      nulStr: "actorKeyId actorUserId comment targetKbId targetPage",
    },
    { tags: Array.isArray(tags) ? tags : [] },
  );
};

export const mapKbProposal = (r: DbRow): S.KbProposal => {
  const warnings = parseJsonValue<unknown>(r.lint_warnings_json);
  const st = s(r, "status");
  return readRow(
    r,
    {
      str: "id kbId workspaceId path title summary proposedMarkdown diffText proposerKind createdAt updatedAt",
      nulStr:
        "baseVersionHash proposerUserId proposerEmail proposerKeyId reviewerUserId reviewerEmail reviewNote appliedCommitSha candidateBranch candidateCommitSha candidateBaseSha rebasedFromSha reverifiedAt reviewedAt",
    },
    {
      status:
        st === "approved" || st === "rejected" || st === "superseded"
          ? st
          : "open",
      lintWarnings: Array.isArray(warnings) ? warnings : [],
      preflightSummary:
        parseJsonValue<S.KbProposalPreflightSummary>(
          r.preflight_summary_json,
        ) ?? null,
    },
  );
};

export const mapVerificationLedger = (r: DbRow): S.VerificationLedger => {
  const data =
    parseJsonValue<Partial<S.VerificationLedger>>(r.ledger_json) ?? {};
  const st = s(r, "status");
  const scenarioPath = ns(r, "scenario_path") ?? data.scenarioPath;
  return {
    id: s(r, "id"),
    kbId: s(r, "kb_id"),
    workspaceId: s(r, "workspace_id"),
    taskKey: s(r, "task_key"),
    ...(scenarioPath ? { scenarioPath } : {}),
    ...(data.environment ? { environment: data.environment } : {}),
    status:
      st === "verified" || st === "blocked" || st === "gap_reported"
        ? st
        : "open",
    actor: s(r, "actor"),
    confirmedFacts: Array.isArray(data.confirmedFacts)
      ? data.confirmedFacts
      : [],
    unconfirmedLeads: Array.isArray(data.unconfirmedLeads)
      ? data.unconfirmedLeads
      : [],
    excludedPaths: Array.isArray(data.excludedPaths) ? data.excludedPaths : [],
    visitedScenarios: Array.isArray(data.visitedScenarios)
      ? data.visitedScenarios
      : [],
    visitedResources: Array.isArray(data.visitedResources)
      ? data.visitedResources
      : [],
    contradictions: Array.isArray(data.contradictions)
      ? data.contradictions
      : [],
    uncoveredScope: Array.isArray(data.uncoveredScope)
      ? data.uncoveredScope
      : [],
    gapRequestIds: Array.isArray(data.gapRequestIds) ? data.gapRequestIds : [],
    stopRecommended: Boolean(data.stopRecommended),
    ...(data.stopReason !== undefined ? { stopReason: data.stopReason } : {}),
    createdAt: s(r, "created_at"),
    updatedAt: s(r, "updated_at"),
  };
};

export const mapScenarioAudit = (r: DbRow): S.ScenarioAuditRun => {
  const trigger = s(r, "trigger");
  const mode = s(r, "mode");
  const status = s(r, "status");
  const summary = parseJsonValue<S.ScenarioAuditSummary>(r.summary_json);
  const findings = parseJsonValue<S.ScenarioAuditFinding[]>(r.findings_json);
  return {
    id: s(r, "id"),
    kbId: s(r, "kb_id"),
    trigger: trigger === "scheduled" || trigger === "sync" ? trigger : "manual",
    mode: mode === "full_self_audit" ? mode : "incremental",
    status:
      status === "findings_detected" ||
      status === "proposed" ||
      status === "failed"
        ? status
        : "clean",
    summary: summary ?? {
      scannedScenarios: 0,
      scannedFiles: 0,
      totalFindings: 0,
      countsByKind: {},
      createdProposalIds: [],
      createdRequestIds: [],
    },
    findings: Array.isArray(findings) ? findings : [],
    createdAt: s(r, "created_at"),
  };
};

export const mapScenarioEvaluationSummary = (r: DbRow): S.RunSummary => ({
  ...parseJsonValue<S.RunSummary>(r.summary)!,
  suiteId: ns(r, "suite_id"),
});

export const mapScenarioEvaluation = (r: DbRow): S.EvaluationRun => ({
  ...mapScenarioEvaluationSummary(r),
  cases: parseJsonValue<S.EvaluationRun["cases"]>(r.cases)!,
});

export const mapBenchmarkRunSummary = (r: DbRow): S.BenchmarkRunSummary => {
  const summary =
    parseJsonValue<Partial<S.BenchmarkRunSummary>>(r.summary_json) ?? {};
  const parentRunId = ns(r, "parent_run_id");
  return {
    id: s(r, "id"),
    kbId: s(r, "kb_id"),
    name: s(r, "name"),
    datasetVersion: s(r, "dataset_version"),
    sutVersion: s(r, "sut_version"),
    evaluatorVersion: s(r, "evaluator_version"),
    ...(parentRunId !== null
      ? { parentRunId }
      : summary.parentRunId === null
        ? { parentRunId: null }
        : {}),
    suiteId: ns(r, "suite_id"),
    ...(typeof summary.suiteBacked === "boolean"
      ? { suiteBacked: summary.suiteBacked }
      : {}),
    ...(summary.evaluatedRevisionSha !== undefined
      ? { evaluatedRevisionSha: summary.evaluatedRevisionSha }
      : {}),
    ...(summary.revision !== undefined ? { revision: summary.revision } : {}),
    createdAt: s(r, "created_at"),
    totalTasks: typeof summary.totalTasks === "number" ? summary.totalTasks : 0,
    ...(summary.rerunTaskCount !== undefined
      ? { rerunTaskCount: summary.rerunTaskCount }
      : {}),
    ...(summary.latencyMs !== undefined
      ? { latencyMs: summary.latencyMs }
      : {}),
    ...(summary.scenarioVsNoKbDelta !== undefined
      ? { scenarioVsNoKbDelta: summary.scenarioVsNoKbDelta }
      : {}),
    ...(summary.scenarioVsRagDelta !== undefined
      ? { scenarioVsRagDelta: summary.scenarioVsRagDelta }
      : {}),
    ...(typeof summary.maxTokens === "number"
      ? { maxTokens: summary.maxTokens }
      : {}),
    executionMode:
      summary.executionMode === "claude-agent-sdk"
        ? "claude-agent-sdk"
        : "deterministic-sim",
    arms: Array.isArray(summary.arms) ? summary.arms : [],
    armSummaries: Array.isArray(summary.armSummaries)
      ? summary.armSummaries
      : [],
  };
};

export const mapBenchmarkRun = (r: DbRow): S.BenchmarkRun => {
  const tasks = parseJsonValue<S.BenchmarkTaskResult[]>(r.tasks_json);
  return {
    ...mapBenchmarkRunSummary(r),
    tasks: Array.isArray(tasks) ? tasks : [],
  };
};

const toEvalSuiteKind = (v: string): S.EvalSuiteKind =>
  (EVAL_SUITE_KINDS as readonly string[]).includes(v)
    ? (v as S.EvalSuiteKind)
    : "both";

const toEvalSuiteProvenance = (
  value: unknown,
  r: DbRow,
): S.EvalSuiteProvenance =>
  parseJsonValue<S.EvalSuiteProvenance>(value) ?? {
    generatorVersion: "unknown",
    generatedFromRevisionSha: s(r, "generated_from_revision_sha"),
    generatedAt: s(r, "created_at"),
    sourceScenarioCount: 0,
    sourcePageCount: 0,
    llmEnriched: false,
    generationMode: "deterministic",
    benchmarkScopeLabel: "context-and-planning",
  };

export const mapEvalSuiteSummary = (r: DbRow): S.EvalSuiteSummary => {
  const data =
    r.suite_json !== undefined
      ? (parseJsonValue<Partial<S.EvalSuite>>(r.suite_json) ?? {})
      : undefined;
  const rawDesc = data !== undefined ? data.description : ns(r, "description");
  const description =
    typeof rawDesc === "string" && rawDesc.length > 0 ? rawDesc : undefined;
  const routingCaseCount =
    data !== undefined
      ? Array.isArray(data.routingCases)
        ? data.routingCases.length
        : 0
      : n(r, "routing_case_count");
  const benchmarkTaskCount =
    data !== undefined
      ? Array.isArray(data.benchmarkTasks)
        ? data.benchmarkTasks.length
        : 0
      : n(r, "benchmark_task_count");
  const positiveCount =
    data !== undefined
      ? typeof data.positiveCount === "number"
        ? data.positiveCount
        : 0
      : n(r, "positive_count");
  const abstentionCount =
    data !== undefined
      ? typeof data.abstentionCount === "number"
        ? data.abstentionCount
        : 0
      : n(r, "abstention_count");
  const leakagePassed =
    data !== undefined
      ? Boolean(data.leakageReport?.passed)
      : b(r, "leakage_passed");
  const leakageErrorCount =
    data !== undefined
      ? Array.isArray(data.leakageReport?.findings)
        ? data.leakageReport.findings.filter((f) => f.severity === "error")
            .length
        : 0
      : n(r, "leakage_error_count");
  return {
    id: s(r, "id"),
    workspaceId: s(r, "workspace_id"),
    kbId: s(r, "kb_id"),
    name: s(r, "name"),
    ...(description ? { description } : {}),
    kind: toEvalSuiteKind(s(r, "kind")),
    datasetVersion: s(r, "dataset_version"),
    generatedFromRevisionSha: s(r, "generated_from_revision_sha"),
    routingCaseCount,
    benchmarkTaskCount,
    positiveCount,
    abstentionCount,
    leakagePassed,
    leakageErrorCount,
    provenance: toEvalSuiteProvenance(
      data !== undefined ? data.provenance : r.provenance_json,
      r,
    ),
    createdBy: s(r, "created_by"),
    createdAt: s(r, "created_at"),
  };
};

export const mapEvalSuite = (r: DbRow): S.EvalSuite => {
  const data = parseJsonValue<Partial<S.EvalSuite>>(r.suite_json) ?? {};
  const description =
    typeof data.description === "string" && data.description.length > 0
      ? data.description
      : undefined;
  const leakageReport = parseJsonValue<S.EvalSuiteLeakageReport>(
    data.leakageReport,
  ) ?? {
    checkedTasks: 0,
    passed: false,
    findings: [],
  };
  return {
    id: s(r, "id"),
    workspaceId: s(r, "workspace_id"),
    kbId: s(r, "kb_id"),
    name: s(r, "name"),
    ...(description ? { description } : {}),
    kind: toEvalSuiteKind(s(r, "kind")),
    datasetVersion: s(r, "dataset_version"),
    generatedFromRevisionSha: s(r, "generated_from_revision_sha"),
    routingCases: Array.isArray(data.routingCases) ? data.routingCases : [],
    benchmarkTasks: Array.isArray(data.benchmarkTasks)
      ? data.benchmarkTasks
      : [],
    positiveCount:
      typeof data.positiveCount === "number" ? data.positiveCount : 0,
    abstentionCount:
      typeof data.abstentionCount === "number" ? data.abstentionCount : 0,
    leakageReport,
    provenance: toEvalSuiteProvenance(data.provenance, r),
    createdBy: s(r, "created_by"),
    createdAt: s(r, "created_at"),
  };
};

export const mapKnowledgeRequest = (r: DbRow): S.KnowledgeRequest =>
  readRow(r, {
    str: "id kbId question createdAt updatedAt",
    nulStr: "answer sourcePage",
  });

export const mapKbFaq = (r: DbRow): S.KbFaq =>
  readRow(
    r,
    {
      str: "id kbId workspaceId question answer createdAt updatedAt",
      nulStr: "sourcePage createdBy",
      num: "hitCount",
      bool: "enabled",
    },
    {
      similarQuestions: asStringArray(r.similar_questions_json),
      tags: asStringArray(r.tags_json),
    },
  );

export const mapComputationReceipt = (r: DbRow): S.ComputationReceiptRecord => {
  const hasResultText = "result_json_text" in r;
  const hasResult = hasResultText
    ? typeof r.result_json_text === "string"
    : r.result_json !== null && r.result_json !== undefined;
  const resultValue = hasResultText
    ? typeof r.result_json_text === "string"
      ? (JSON.parse(r.result_json_text) as unknown)
      : undefined
    : r.result_json;
  return readRow(
    r,
    {
      str: "id workspaceId kbId runtime jobId executedArtifact executedAt executorActor payloadSha256 createdAt",
      nulStr: "pagePath computationDigest contractDigest resultHash jobLogUrl",
    },
    {
      boundParameters: asRecord(r.bound_parameters_json),
      status: s(r, "status") === "failed" ? "failed" : "succeeded",
      receiptFields: asRecord(r.receipt_fields_json),
      ...(hasResult ? { resultValue } : {}),
    },
  );
};

export const mapComputationApproval = (r: DbRow): S.ComputationApprovalRecord =>
  readRow(r, {
    str: "id workspaceId kbId pagePath revisionSha contractDigest computationDigest approvedBy approvedAt",
    nulStr: "note",
  });

export const mapSectionHit = (
  r: DbRow,
  scoreOverride?: number,
): T.IndexedSectionHit =>
  readRow(
    r,
    {
      str: "kbId workspaceId page section ref title heading description excerpt prose",
    },
    {
      sourcePaths: asStringArray(r.source_paths ?? r.source_paths_json),
      score:
        scoreOverride ??
        (r.rank !== undefined ? Math.max(0.001, -n(r, "rank")) : n(r, "score")),
    },
  );

export const buildWorkspaceKbAggregates = (
  sourceRows: readonly DbRow[],
  claimRows: readonly DbRow[],
  latestJobRows: readonly DbRow[],
  lastCompleteRows: readonly DbRow[],
  reviewRows: readonly DbRow[],
  rawRows: readonly DbRow[],
  myRequests: readonly DbRow[],
): Map<string, T.WorkspaceKbAggregate> => {
  const result = new Map<string, T.WorkspaceKbAggregate>();
  const ensure = (kbId: string) => {
    let agg = result.get(kbId);
    if (!agg) {
      agg = {
        kbId,
        sourceCount: 0,
        sourcesDigest: "empty",
        pendingSourceCount: 0,
        errorSourceCount: 0,
        failedConnectionCount: 0,
        partialConnectionCount: 0,
        openProposalCount: 0,
        openRequestCount: 0,
        myRequestCount: 0,
        myAnsweredCount: 0,
        openFeedbackCount: 0,
        claimsPageCount: 0,
        claimsDigest: "empty",
        lastJobStatus: null,
        lastCompiledAt: null,
      };
      result.set(kbId, agg);
    }
    return agg;
  };
  const digest = (parts: string[]) =>
    new Bun.CryptoHasher("sha256")
      .update(parts.join("|"))
      .digest("hex")
      .slice(0, 16);

  for (const r of myRequests) {
    const agg = ensure(s(r, "kb_id"));
    agg.myRequestCount = n(r, "total");
    agg.myAnsweredCount = n(r, "answered");
  }
  for (const r of rawRows)
    ensure(s(r, "kb_id")).sourceCount += n(r, "raw_files");
  for (const r of latestJobRows)
    ensure(s(r, "kb_id")).lastJobStatus = s(r, "status");
  for (const r of lastCompleteRows)
    ensure(s(r, "kb_id")).lastCompiledAt = ns(r, "compiled_at");
  for (const r of reviewRows) {
    const agg = ensure(s(r, "kb_id"));
    agg.failedConnectionCount = n(r, "failed_connections");
    agg.partialConnectionCount = n(r, "partial_connections");
    agg.openProposalCount = n(r, "proposals");
    agg.openRequestCount = n(r, "requests");
    agg.openFeedbackCount = n(r, "feedback");
  }
  const srcParts = new Map<string, string[]>();
  for (const r of sourceRows) {
    const kbId = s(r, "kb_id");
    const agg = ensure(kbId);
    agg.sourceCount += 1;
    if (r.status === "error") agg.errorSourceCount += 1;
    if (
      r.status === "ready" &&
      (!agg.lastCompiledAt ||
        Date.parse(ns(r, "last_synced_at") ?? s(r, "updated_at")) >
          Date.parse(agg.lastCompiledAt))
    )
      agg.pendingSourceCount += 1;
    const list = srcParts.get(kbId) ?? [];
    list.push(
      `${s(r, "id")}:${ns(r, "content_hash") ?? ""}:${s(r, "updated_at")}`,
    );
    srcParts.set(kbId, list);
  }
  for (const [kbId, parts] of srcParts)
    ensure(kbId).sourcesDigest = digest(parts);

  const clmParts = new Map<string, string[]>();
  for (const r of claimRows) {
    const kbId = s(r, "kb_id");
    ensure(kbId).claimsPageCount += 1;
    const list = clmParts.get(kbId) ?? [];
    list.push(`${s(r, "page")}:${s(r, "updated_at")}`);
    clmParts.set(kbId, list);
  }
  for (const [kbId, parts] of clmParts)
    ensure(kbId).claimsDigest = digest(parts);

  return result;
};

export const buildWorkspaceUsageSummary = (
  params: {
    workspaceId: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  },
  kindRows: readonly DbRow[],
  kbRows: readonly DbRow[],
): S.WorkspaceUsageSummary => {
  let totalEvents = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  const byKind: S.UsageKindBreakdown[] = [];
  for (const r of kindRows) {
    const count = n(r, "count");
    const inputTokens = n(r, "input_tokens");
    const outputTokens = n(r, "output_tokens");
    const rowTotal = n(r, "total_tokens");
    totalEvents += count;
    totalInputTokens += inputTokens;
    totalOutputTokens += outputTokens;
    totalTokens += rowTotal;
    const kind = s(r, "kind");
    if ((USAGE_EVENT_KINDS as readonly string[]).includes(kind)) {
      byKind.push({
        kind: kind as S.UsageEventKind,
        count,
        inputTokens,
        outputTokens,
        totalTokens: rowTotal,
      });
    }
  }
  byKind.sort(
    (a, c) => c.totalTokens - a.totalTokens || a.kind.localeCompare(c.kind),
  );
  const byKb = kbRows.flatMap((r) => {
    const kbId = ns(r, "kb_id");
    return kbId
      ? [
          {
            kbId,
            totalEvents: n(r, "total_events"),
            totalTokens: n(r, "total_tokens"),
          },
        ]
      : [];
  });
  const monthlyQuotaTokens = Math.max(0, Math.trunc(params.monthlyQuotaTokens));
  return {
    workspaceId: params.workspaceId,
    periodDays: params.periodDays,
    totalEvents,
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    monthlyQuotaTokens,
    quotaExceeded: monthlyQuotaTokens > 0 && totalTokens >= monthlyQuotaTokens,
    byKind,
    byKb,
  };
};
