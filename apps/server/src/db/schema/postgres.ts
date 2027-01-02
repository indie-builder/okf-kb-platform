import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  doublePrecision,
  index as ix,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex as uix,
} from "drizzle-orm/pg-core";

const CAS = { onDelete: "cascade" } as const;
const NUL = { onDelete: "set null" } as const;
const RES = { onDelete: "restrict" } as const;
const pk = (n = "id") => text(n).primaryKey();
const req = (n: string) => text(n).notNull();
const wsFk = () => req("workspace_id").references(() => workspaces.id, CAS);
const kbFk = () => req("kb_id").references(() => knowledgeBases.id, CAS);
const usrFk = () => req("user_id").references(() => users.id, CAS);
const int0 = (n: string) => integer(n).notNull().default(0);
const boolF = (n: string) => boolean(n).notNull().default(false);
const jbRec = (n: string) =>
  jsonb(n).$type<Record<string, unknown>>().notNull().default({});
const jbArr = <T = unknown>(n: string) =>
  jsonb(n).$type<T[]>().notNull().default([]);
const ts = () => ({
  createdAt: req("created_at"),
  updatedAt: req("updated_at"),
});

export const workspaces = pgTable("workspaces", {
  id: pk(),
  slug: req("slug").unique(),
  name: req("name"),
  description: text("description"),
  ...ts(),
});

export const users = pgTable("users", {
  id: pk(),
  email: req("email").unique(),
  name: req("name"),
  avatarUrl: text("avatar_url"),
  passwordHash: text("password_hash"),
  systemRole: req("system_role").default("user"),
  status: req("status").default("active"),
  lastLoginAt: text("last_login_at"),
  ...ts(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: pk(),
    userId: usrFk(),
    tokenHash: req("token_hash").unique(),
    clientType: req("client_type").default("web"),
    userAgent: text("user_agent"),
    ipAddress: text("ip_address"),
    expiresAt: req("expires_at"),
    lastSeenAt: req("last_seen_at"),
    revokedAt: text("revoked_at"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_sessions_user_revoked").on(t.userId, t.revokedAt),
    ix("idx_sessions_expires_at").on(t.expiresAt),
  ],
);

export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: pk(),
    workspaceId: wsFk(),
    email: req("email"),
    role: req("role"),
    tokenHash: req("token_hash").unique(),
    invitedByUserId: text("invited_by_user_id").references(() => users.id, NUL),
    expiresAt: req("expires_at"),
    acceptedAt: text("accepted_at"),
    revokedAt: text("revoked_at"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_workspace_invitations_ws_email").on(t.workspaceId, t.email),
    ix("idx_workspace_invitations_expires_at").on(t.expiresAt),
  ],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: pk(),
    workspaceId: wsFk(),
    userId: usrFk(),
    email: req("email"),
    name: text("name"),
    role: req("role"),
    ...ts(),
  },
  (t) => [
    uix("idx_workspace_members_ws_user").on(t.workspaceId, t.userId),
    ix("idx_workspace_members_user").on(t.userId),
  ],
);

export const apiKeys = pgTable("api_keys", {
  id: pk(),
  workspaceId: wsFk(),
  name: req("name"),
  prefix: req("prefix"),
  keyHash: req("key_hash").unique(),
  role: req("role"),
  createdByUserId: text("created_by_user_id").references(() => users.id, NUL),
  scopesJson: jsonb("scopes_json").$type<string[] | null>(),
  allowedKbIdsJson: jsonb("allowed_kb_ids_json").$type<string[] | null>(),
  isGlobalDevKey: boolF("is_global_dev_key"),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
  createdAt: req("created_at"),
});

export const knowledgeBases = pgTable(
  "knowledge_bases",
  {
    id: pk(),
    workspaceId: wsFk(),
    slug: req("slug"),
    name: req("name"),
    description: text("description"),
    mode: req("mode"),
    language: req("language"),
    storagePath: text("storage_path"),
    gitBranch: text("git_branch"),
    pageCount: int0("page_count"),
    qaConfigJson: jsonb("qa_config_json").$type<Record<
      string,
      unknown
    > | null>(),
    protectStablePages: boolF("protect_stable_pages"),
    ...ts(),
  },
  (t) => [uix("idx_knowledge_bases_ws_slug").on(t.workspaceId, t.slug)],
);

export const dataSources = pgTable(
  "data_sources",
  {
    id: pk(),
    kbId: kbFk(),
    type: req("type"),
    name: req("name"),
    uri: text("uri"),
    status: req("status"),
    configJson: jbRec("config_json"),
    contentHash: text("content_hash"),
    metadataJson: jbRec("metadata_json"),
    lastSyncedAt: text("last_synced_at"),
    error: text("error"),
    externalConnectionId: text("external_connection_id"),
    externalUri: text("external_uri"),
    ...ts(),
  },
  (t) => [
    ix("idx_data_sources_kb_sha256").on(t.kbId, t.contentHash),
    ix("idx_data_sources_kb_ext_uri").on(t.kbId, t.externalUri),
    ix("idx_data_sources_ext_conn").on(t.externalConnectionId),
  ],
);

export const sourceChunks = pgTable("source_chunks", {
  id: pk(),
  sourceId: req("source_id").references(() => dataSources.id, CAS),
  kbId: kbFk(),
  chunkIndex: integer("chunk_index").notNull(),
  content: req("content"),
  metadataJson: jbRec("metadata_json"),
});

export const compileJobs = pgTable(
  "compile_jobs",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    type: req("type"),
    status: req("status"),
    progress: doublePrecision("progress").notNull().default(0),
    totalPages: integer("total_pages"),
    completedPages: integer("completed_pages"),
    currentStep: text("current_step"),
    message: text("message"),
    error: text("error"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    claimToken: text("claim_token"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    attempts: int0("attempts"),
    maxAttempts: integer("max_attempts").notNull().default(3),
    ...ts(),
  },
  (t) => [
    ix("idx_compile_jobs_status_created").on(t.status, t.createdAt),
    ix("idx_compile_jobs_kb_created").on(t.kbId, t.createdAt),
    ix("idx_compile_jobs_ws_kb_created").on(
      t.workspaceId,
      t.kbId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);

export const compileJobOptions = pgTable("compile_job_options", {
  jobId: pk("job_id").references(() => compileJobs.id, CAS),
  optionsJson: jbRec("options_json"),
});

export const kbRuns = pgTable("kb_runs", {
  id: pk(),
  kbId: kbFk(),
  workspaceId: wsFk(),
  mode: req("mode"),
  language: req("language"),
  status: req("status"),
  initialProvenanceJson: jbArr("initial_provenance_json"),
  planJson: jsonb("plan_json").$type<unknown>(),
  completedPagesJson: jbArr<string>("completed_pages_json"),
  summary: text("summary"),
  ...ts(),
  finishedAt: text("finished_at"),
});

export const pageClaims = pgTable(
  "page_claims",
  {
    kbId: kbFk(),
    page: req("page"),
    claimsJson: jsonb("claims_json").$type<unknown>().notNull(),
    updatedAt: req("updated_at"),
  },
  (t) => [primaryKey({ columns: [t.kbId, t.page] })],
);

export const wikiSections = pgTable(
  "wiki_sections",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    page: req("page"),
    section: req("section"),
    ref: req("ref"),
    title: req("title"),
    heading: req("heading"),
    description: req("description"),
    identifiers: req("identifiers"),
    prose: req("prose"),
    sourcePaths: jbArr<string>("source_paths"),
    excerpt: req("excerpt"),
    contentHash: text("content_hash"),
    updatedAt: req("updated_at"),
  },
  (t) => [
    uix("idx_wiki_sections_kb_page_section").on(t.kbId, t.page, t.section),
    ix("idx_wiki_sections_ws_kb").on(t.workspaceId, t.kbId),
    ix("idx_wiki_sections_kb_page").on(t.kbId, t.page),
    ix("idx_wiki_sections_kb_hash").on(t.kbId, t.contentHash),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: pk(),
    workspaceId: req("workspace_id"),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    actorEmail: text("actor_email"),
    authType: req("auth_type").default("api_key"),
    actorRole: req("actor_role"),
    action: req("action"),
    resourceType: req("resource_type"),
    resourceId: text("resource_id"),
    requestId: text("request_id"),
    traceId: text("trace_id"),
    metadataJson: jbRec("metadata_json"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_audit_logs_ws_created").on(t.workspaceId, t.createdAt),
    ix("idx_audit_logs_trace_id").on(t.traceId),
    ix("idx_audit_logs_ws_actor_user").on(t.workspaceId, t.actorUserId),
  ],
);

export const externalSyncConnections = pgTable(
  "external_sync_connections",
  {
    id: pk(),
    workspaceId: wsFk(),
    kbId: kbFk(),
    name: req("name"),
    type: req("type"),
    sourceIdentityKey: text("source_identity_key"),
    status: req("status").default("active"),
    syncMode: req("sync_mode").default("incremental"),
    syncSchedule: text("sync_schedule"),
    autoCompile: boolean("auto_compile").notNull().default(true),
    autoGenerateScenarios: boolF("auto_generate_scenarios"),
    autoEvalSuiteId: text("auto_eval_suite_id").references(
      () => evalSuites.id,
      RES,
    ),
    syncDeletions: boolF("sync_deletions"),
    pendingResync: boolF("pending_resync"),
    pendingResyncSeq: int0("pending_resync_seq"),
    needsCompile: boolF("needs_compile"),
    needsReconcile: boolF("needs_reconcile"),
    encryptedConfig: req("encrypted_config"),
    lastSyncAt: text("last_sync_at"),
    lastSyncStatus: text("last_sync_status"),
    lastSyncCursorJson: jsonb("last_sync_cursor_json").$type<
      Record<string, unknown>
    >(),
    lastSyncSummaryJson: jsonb("last_sync_summary_json").$type<
      Record<string, unknown>
    >(),
    errorMessage: text("error_message"),
    ...ts(),
  },
  (t) => [
    ix("idx_ext_sync_conn_kb").on(t.kbId, t.createdAt),
    ix("idx_ext_sync_conn_sched").on(t.status, t.syncSchedule),
    uix("idx_ext_sync_conn_ws_identity")
      .on(t.workspaceId, t.sourceIdentityKey)
      .where(sql`${t.sourceIdentityKey} IS NOT NULL`),
  ],
);

export const syncProvisioningOperations = pgTable(
  "sync_provisioning_operations",
  {
    id: pk(),
    workspaceId: wsFk(),
    kbId: kbFk(),
    connectionId: req("connection_id").references(
      () => externalSyncConnections.id,
      CAS,
    ),
    sourceIdentityKey: req("source_identity_key"),
    connectorType: req("connector_type"),
    status: req("status"),
    reusedKb: boolF("reused_kb"),
    reusedConnection: boolF("reused_connection"),
    syncRunId: text("sync_run_id"),
    compileJobId: text("compile_job_id"),
    evaluatedRevisionSha: text("evaluated_revision_sha"),
    evalEvaluationRunId: text("eval_evaluation_run_id"),
    evalBenchmarkRunId: text("eval_benchmark_run_id"),
    generatedDomainCount: int0("generated_domain_count"),
    generatedScenarioCount: int0("generated_scenario_count"),
    proposalCount: int0("proposal_count"),
    stagesJson: jbRec("stages_json"),
    errorMessage: text("error_message"),
    traceId: text("trace_id"),
    ...ts(),
    finishedAt: text("finished_at"),
  },
  (t) => [
    ix("idx_sync_prov_ops_ws_created").on(t.workspaceId, t.createdAt.desc()),
    ix("idx_sync_prov_ops_conn_created").on(t.connectionId, t.createdAt.desc()),
    ix("idx_sync_prov_ops_kb_created").on(t.kbId, t.createdAt.desc()),
    ix("idx_sync_prov_ops_compile_job").on(t.compileJobId),
    uix("idx_sync_prov_ops_active_conn")
      .on(t.connectionId)
      .where(
        sql`${t.status} IN ('queued', 'syncing', 'compiling', 'generating_scenarios')`,
      ),
  ],
);

export const syncRunLogs = pgTable(
  "sync_run_logs",
  {
    id: pk(),
    connectionId: req("connection_id").references(
      () => externalSyncConnections.id,
      CAS,
    ),
    kbId: kbFk(),
    workspaceId: wsFk(),
    status: req("status"),
    trigger: req("trigger"),
    syncMode: req("sync_mode"),
    itemsAdded: int0("items_added"),
    itemsUpdated: int0("items_updated"),
    itemsDeleted: int0("items_deleted"),
    itemsSkipped: int0("items_skipped"),
    compileJobId: text("compile_job_id"),
    driftIssueCount: int0("drift_issue_count"),
    errorMessage: text("error_message"),
    traceId: text("trace_id"),
    startedAt: req("started_at"),
    finishedAt: text("finished_at"),
  },
  (t) => [ix("idx_sync_run_logs_conn_started").on(t.connectionId, t.startedAt)],
);

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: pk(),
    workspaceId: wsFk(),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    title: req("title"),
    kbIdsJson: jbArr<string>("kb_ids_json"),
    activeProfile: req("active_profile").default("cross-kb"),
    pinned: boolF("pinned"),
    shareTokenHash: text("share_token_hash"),
    shareExpiresAt: text("share_expires_at"),
    messageCount: int0("message_count"),
    lastMessageAt: text("last_message_at"),
    ...ts(),
  },
  (t) => [
    ix("idx_chat_sessions_ws_pinned_last").on(
      t.workspaceId,
      t.pinned,
      t.lastMessageAt,
      t.updatedAt,
    ),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: pk(),
    sessionId: req("session_id").references(() => chatSessions.id, CAS),
    parentMessageId: text("parent_message_id"),
    role: req("role"),
    partsJson: jbArr<Record<string, unknown>>("parts_json"),
    plainText: req("plain_text").default(""),
    mode: text("mode"),
    profileUsed: text("profile_used"),
    citationsJson: jbArr("citations_json"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: doublePrecision("latency_ms"),
    ttftMs: doublePrecision("ttft_ms"),
    aborted: boolF("aborted"),
    traceId: text("trace_id"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_chat_messages_session_created").on(t.sessionId, t.createdAt),
    ix("idx_chat_messages_session_parent").on(t.sessionId, t.parentMessageId),
  ],
);

export const chatFeedback = pgTable(
  "chat_feedback",
  {
    id: pk(),
    workspaceId: wsFk(),
    sessionId: req("session_id").references(() => chatSessions.id, CAS),
    messageId: req("message_id").references(() => chatMessages.id, CAS),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    rating: req("rating"),
    tagsJson: jbArr<string>("tags_json"),
    comment: text("comment"),
    targetKbId: text("target_kb_id"),
    targetPage: text("target_page"),
    governanceStatus: req("governance_status").default("open"),
    ...ts(),
  },
  (t) => [
    ix("idx_chat_feedback_ws_created").on(t.workspaceId, t.createdAt),
    ix("idx_chat_feedback_kb_status").on(t.targetKbId, t.governanceStatus),
    ix("idx_chat_feedback_message").on(t.messageId),
  ],
);

export const kbProposals = pgTable(
  "kb_proposals",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    path: req("path"),
    title: req("title"),
    summary: req("summary").default(""),
    status: req("status").default("open"),
    baseVersionHash: text("base_version_hash"),
    proposedMarkdown: req("proposed_markdown"),
    diffText: req("diff_text").default(""),
    lintWarningsJson: jbArr("lint_warnings_json"),
    claimOpsJson: jsonb("claim_ops_json").$type<unknown[] | null>(),
    preflightSummaryJson: jsonb("preflight_summary_json").$type<Record<
      string,
      unknown
    > | null>(),
    proposerUserId: text("proposer_user_id"),
    proposerEmail: text("proposer_email"),
    proposerKeyId: text("proposer_key_id"),
    proposerKind: req("proposer_kind"),
    reviewerUserId: text("reviewer_user_id"),
    reviewerEmail: text("reviewer_email"),
    reviewNote: text("review_note"),
    appliedCommitSha: text("applied_commit_sha"),
    candidateBranch: text("candidate_branch"),
    candidateCommitSha: text("candidate_commit_sha"),
    candidateBaseSha: text("candidate_base_sha"),
    rebasedFromSha: text("rebased_from_sha"),
    reverifiedAt: text("reverified_at"),
    ...ts(),
    reviewedAt: text("reviewed_at"),
  },
  (t) => [
    ix("idx_kb_proposals_kb_status_created").on(t.kbId, t.status, t.createdAt),
  ],
);

export const evalSuites = pgTable(
  "eval_suites",
  {
    id: pk(),
    workspaceId: wsFk(),
    kbId: kbFk(),
    name: req("name"),
    kind: req("kind"),
    datasetVersion: req("dataset_version"),
    generatedFromRevisionSha: req("generated_from_revision_sha"),
    suiteJson: jsonb("suite_json").$type<Record<string, unknown>>().notNull(),
    createdBy: req("created_by"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_eval_suites_kb").on(t.kbId, t.createdAt.desc()),
    ix("idx_eval_suites_ws_kb").on(t.workspaceId, t.kbId, t.createdAt.desc()),
  ],
);

export const scenarioEvaluations = pgTable(
  "scenario_evaluations",
  {
    id: pk(),
    kbId: kbFk(),
    suiteId: text("suite_id").references(() => evalSuites.id, NUL),
    createdAt: req("created_at"),
    summary: jsonb("summary").notNull(),
    cases: jsonb("cases").notNull(),
  },
  (t) => [
    ix("idx_scenario_evaluations_kb").on(t.kbId, t.createdAt.desc()),
    ix("idx_scenario_evaluations_suite")
      .on(t.suiteId)
      .where(sql`${t.suiteId} IS NOT NULL`),
  ],
);

export const verificationLedgers = pgTable(
  "verification_ledgers",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    taskKey: req("task_key"),
    scenarioPath: text("scenario_path"),
    status: req("status").default("open"),
    actor: req("actor"),
    ledgerJson: jsonb("ledger_json").$type<Record<string, unknown>>().notNull(),
    ...ts(),
  },
  (t) => [
    ix("idx_verification_ledgers_kb_updated").on(t.kbId, t.updatedAt.desc()),
    ix("idx_verification_ledgers_ws_task").on(t.workspaceId, t.taskKey),
  ],
);

export const scenarioAudits = pgTable(
  "scenario_audits",
  {
    id: pk(),
    kbId: kbFk(),
    trigger: req("trigger"),
    mode: req("mode"),
    status: req("status"),
    summaryJson: jsonb("summary_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    findingsJson: jsonb("findings_json").$type<unknown[]>().notNull(),
    createdAt: req("created_at"),
  },
  (t) => [ix("idx_scenario_audits_kb").on(t.kbId, t.createdAt.desc())],
);

export const benchmarkRuns = pgTable(
  "benchmark_runs",
  {
    id: pk(),
    kbId: kbFk(),
    name: req("name"),
    datasetVersion: req("dataset_version"),
    sutVersion: req("sut_version"),
    evaluatorVersion: req("evaluator_version"),
    parentRunId: text("parent_run_id"),
    suiteId: text("suite_id").references(() => evalSuites.id, NUL),
    createdAt: req("created_at"),
    summaryJson: jsonb("summary_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    tasksJson: jsonb("tasks_json").$type<unknown[]>().notNull(),
  },
  (t) => [
    ix("idx_benchmark_runs_kb").on(t.kbId, t.createdAt.desc()),
    ix("idx_benchmark_runs_suite")
      .on(t.suiteId)
      .where(sql`${t.suiteId} IS NOT NULL`),
  ],
);

export const kbRequests = pgTable(
  "kb_requests",
  {
    id: pk(),
    kbId: kbFk(),
    requester: req("requester"),
    question: req("question"),
    answer: text("answer"),
    sourcePage: text("source_page"),
    ...ts(),
  },
  (t) => [ix("idx_kb_requests_kb").on(t.kbId, t.createdAt.desc())],
);

export const kbFaqs = pgTable(
  "kb_faqs",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    question: req("question"),
    similarQuestionsJson: jbArr<string>("similar_questions_json"),
    answer: req("answer"),
    sourcePage: text("source_page"),
    tagsJson: jbArr<string>("tags_json"),
    enabled: boolean("enabled").notNull().default(true),
    hitCount: int0("hit_count"),
    createdBy: text("created_by"),
    ...ts(),
  },
  (t) => [ix("idx_kb_faqs_kb_enabled").on(t.kbId, t.enabled, t.updatedAt)],
);

export const usageEvents = pgTable(
  "usage_events",
  {
    id: pk(),
    workspaceId: req("workspace_id"),
    kbId: text("kb_id"),
    kind: req("kind"),
    model: text("model"),
    inputTokens: int0("input_tokens"),
    outputTokens: int0("output_tokens"),
    totalTokens: int0("total_tokens"),
    metadataJson: jbRec("metadata_json"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_usage_events_ws_created").on(t.workspaceId, t.createdAt),
    ix("idx_usage_events_kb_created").on(t.kbId, t.createdAt),
  ],
);

export const attestedComputationReceipts = pgTable(
  "attested_computation_receipts",
  {
    id: pk(),
    workspaceId: req("workspace_id").references(() => workspaces.id, RES),
    kbId: req("kb_id").references(() => knowledgeBases.id, RES),
    runtime: req("runtime"),
    jobId: req("job_id"),
    pagePath: text("page_path"),
    computationDigest: text("computation_digest"),
    contractDigest: text("contract_digest"),
    executedArtifact: req("executed_artifact"),
    boundParametersJson: jsonb("bound_parameters_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    status: req("status"),
    receiptFieldsJson: jsonb("receipt_fields_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    resultJson: jsonb("result_json").$type<unknown>(),
    resultHash: text("result_hash"),
    executedAt: req("executed_at"),
    executorActor: req("executor_actor"),
    jobLogUrl: text("job_log_url"),
    payloadSha256: req("payload_sha256"),
    createdAt: req("created_at"),
  },
  (t) => [
    unique().on(t.kbId, t.runtime, t.jobId),
    ix("idx_attested_receipts_kb_created").on(t.kbId, t.createdAt.desc()),
  ],
);

export const attestedComputationApprovals = pgTable(
  "attested_computation_approvals",
  {
    id: pk(),
    workspaceId: req("workspace_id").references(() => workspaces.id, RES),
    kbId: req("kb_id").references(() => knowledgeBases.id, RES),
    pagePath: req("page_path"),
    revisionSha: req("revision_sha"),
    contractDigest: req("contract_digest"),
    computationDigest: req("computation_digest"),
    approvedBy: req("approved_by"),
    approvedAt: req("approved_at"),
    note: text("note"),
  },
  (t) => [
    unique().on(t.kbId, t.pagePath, t.contractDigest, t.computationDigest),
    ix("idx_attested_approvals_kb_page").on(
      t.kbId,
      t.pagePath,
      t.approvedAt.desc(),
    ),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    scope: req("scope"),
    path: req("path"),
    idempotencyKey: req("idempotency_key"),
    fingerprint: req("fingerprint"),
    status: integer("status"),
    contentType: text("content_type"),
    responseBody: text("response_body"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.path, t.idempotencyKey] }),
    ix("idx_idempotency_keys_expires_at").on(t.expiresAt),
  ],
);

export const postgresSchema = {
  workspaces,
  users,
  sessions,
  workspaceInvitations,
  workspaceMembers,
  apiKeys,
  knowledgeBases,
  dataSources,
  sourceChunks,
  compileJobs,
  compileJobOptions,
  kbRuns,
  pageClaims,
  wikiSections,
  auditLogs,
  externalSyncConnections,
  syncProvisioningOperations,
  syncRunLogs,
  chatSessions,
  chatMessages,
  chatFeedback,
  kbProposals,
  scenarioEvaluations,
  verificationLedgers,
  scenarioAudits,
  evalSuites,
  benchmarkRuns,
  kbRequests,
  kbFaqs,
  usageEvents,
  attestedComputationReceipts,
  attestedComputationApprovals,
  idempotencyKeys,
};
