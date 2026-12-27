import {
  blob,
  index as ix,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex as uix,
} from "drizzle-orm/sqlite-core";

const CAS = { onDelete: "cascade" } as const;
const NUL = { onDelete: "set null" } as const;
const pk = (n = "id") => text(n).primaryKey();
const req = (n: string) => text(n).notNull();
const wsFk = () => req("workspace_id").references(() => workspaces.id, CAS);
const kbFk = () => req("kb_id").references(() => knowledgeBases.id, CAS);
const usrFk = () => req("user_id").references(() => users.id, CAS);
const int0 = (n: string) => integer(n).notNull().default(0);
const ts = () => ({
  createdAt: req("created_at"),
  updatedAt: req("updated_at"),
});

export const workspaces = sqliteTable("workspaces", {
  id: pk(),
  slug: req("slug").unique(),
  name: req("name"),
  description: text("description"),
  ...ts(),
});

export const users = sqliteTable("users", {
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

export const sessions = sqliteTable(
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

export const workspaceInvitations = sqliteTable(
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

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    id: pk(),
    workspaceId: wsFk(),
    userId: req("user_id"),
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

export const apiKeys = sqliteTable("api_keys", {
  id: pk(),
  workspaceId: wsFk(),
  name: req("name"),
  prefix: req("prefix"),
  keyHash: req("key_hash").unique(),
  role: req("role"),
  createdByUserId: text("created_by_user_id"),
  scopesJson: text("scopes_json"),
  allowedKbIdsJson: text("allowed_kb_ids_json"),
  isGlobalDevKey: int0("is_global_dev_key"),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
  createdAt: req("created_at"),
});

export const knowledgeBases = sqliteTable(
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
    qaConfigJson: text("qa_config_json"),
    protectStablePages: int0("protect_stable_pages"),
    ...ts(),
  },
  (t) => [uix("idx_knowledge_bases_ws_slug").on(t.workspaceId, t.slug)],
);

export const dataSources = sqliteTable(
  "data_sources",
  {
    id: pk(),
    kbId: kbFk(),
    type: req("type"),
    name: req("name"),
    uri: text("uri"),
    status: req("status"),
    configJson: req("config_json"),
    contentHash: text("content_hash"),
    metadataJson: req("metadata_json"),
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

export const sourceChunks = sqliteTable("source_chunks", {
  id: pk(),
  sourceId: req("source_id").references(() => dataSources.id, CAS),
  kbId: kbFk(),
  chunkIndex: integer("chunk_index").notNull(),
  content: req("content"),
  metadataJson: req("metadata_json"),
});

export const compileJobs = sqliteTable(
  "compile_jobs",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    type: req("type"),
    status: req("status"),
    progress: real("progress").notNull().default(0),
    totalPages: integer("total_pages"),
    completedPages: integer("completed_pages"),
    currentStep: text("current_step"),
    message: text("message"),
    error: text("error"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    ...ts(),
  },
  (t) => [
    ix("idx_compile_jobs_status_created").on(t.status, t.createdAt),
    ix("idx_compile_jobs_kb_created").on(t.kbId, t.createdAt),
  ],
);

export const compileJobOptions = sqliteTable("compile_job_options", {
  jobId: pk("job_id").references(() => compileJobs.id, CAS),
  optionsJson: req("options_json").default("{}"),
});

export const kbRuns = sqliteTable("kb_runs", {
  id: pk(),
  kbId: kbFk(),
  workspaceId: wsFk(),
  mode: req("mode"),
  language: req("language"),
  status: req("status"),
  initialProvenanceJson: req("initial_provenance_json"),
  planJson: text("plan_json"),
  completedPagesJson: req("completed_pages_json"),
  summary: text("summary"),
  ...ts(),
  finishedAt: text("finished_at"),
});

export const pageClaims = sqliteTable(
  "page_claims",
  {
    kbId: kbFk(),
    page: req("page"),
    claimsJson: req("claims_json"),
    updatedAt: req("updated_at"),
  },
  (t) => [primaryKey({ columns: [t.kbId, t.page] })],
);

export const wikiSections = sqliteTable(
  "wiki_sections",
  {
    kbId: kbFk(),
    workspaceId: req("workspace_id"),
    page: req("page"),
    section: req("section"),
    ref: req("ref"),
    title: req("title"),
    heading: req("heading"),
    description: req("description"),
    identifiers: req("identifiers"),
    prose: req("prose"),
    sourcePathsJson: req("source_paths_json"),
    excerpt: req("excerpt"),
    contentHash: text("content_hash"),
    updatedAt: req("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.kbId, t.page, t.section] }),
    ix("idx_wiki_sections_ws_kb").on(t.workspaceId, t.kbId),
    ix("idx_wiki_sections_kb_hash").on(t.kbId, t.contentHash),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: pk(),
    workspaceId: wsFk(),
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
    metadataJson: req("metadata_json").default("{}"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_audit_logs_ws_created").on(t.workspaceId, t.createdAt),
    ix("idx_audit_logs_trace_id").on(t.traceId),
    ix("idx_audit_logs_ws_actor_user").on(t.workspaceId, t.actorUserId),
  ],
);

export const externalSyncConnections = sqliteTable(
  "external_sync_connections",
  {
    id: pk(),
    workspaceId: wsFk(),
    kbId: kbFk(),
    name: req("name"),
    type: req("type"),
    status: req("status").default("active"),
    syncMode: req("sync_mode").default("incremental"),
    syncSchedule: text("sync_schedule"),
    autoCompile: integer("auto_compile").notNull().default(1),
    syncDeletions: int0("sync_deletions"),
    encryptedConfig: req("encrypted_config"),
    lastSyncAt: text("last_sync_at"),
    lastSyncStatus: text("last_sync_status"),
    lastSyncCursorJson: text("last_sync_cursor_json"),
    lastSyncSummaryJson: text("last_sync_summary_json"),
    errorMessage: text("error_message"),
    ...ts(),
  },
  (t) => [
    ix("idx_ext_sync_conn_kb").on(t.kbId, t.createdAt),
    ix("idx_ext_sync_conn_sched").on(t.status, t.syncSchedule),
  ],
);

export const syncRunLogs = sqliteTable(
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

export const chatSessions = sqliteTable(
  "chat_sessions",
  {
    id: pk(),
    workspaceId: wsFk(),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    title: req("title"),
    kbIdsJson: req("kb_ids_json").default("[]"),
    activeProfile: req("active_profile").default("cross-kb"),
    pinned: int0("pinned"),
    shareToken: text("share_token").unique(),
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

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: pk(),
    sessionId: req("session_id").references(() => chatSessions.id, CAS),
    parentMessageId: text("parent_message_id"),
    role: req("role"),
    partsJson: req("parts_json").default("[]"),
    plainText: req("plain_text").default(""),
    mode: text("mode"),
    profileUsed: text("profile_used"),
    citationsJson: req("citations_json").default("[]"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: real("latency_ms"),
    ttftMs: real("ttft_ms"),
    aborted: int0("aborted"),
    traceId: text("trace_id"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_chat_messages_session_created").on(t.sessionId, t.createdAt),
    ix("idx_chat_messages_session_parent").on(t.sessionId, t.parentMessageId),
  ],
);

export const chatFeedback = sqliteTable(
  "chat_feedback",
  {
    id: pk(),
    workspaceId: wsFk(),
    sessionId: req("session_id").references(() => chatSessions.id, CAS),
    messageId: req("message_id").references(() => chatMessages.id, CAS),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    rating: req("rating"),
    tagsJson: req("tags_json").default("[]"),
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

export const kbProposals = sqliteTable(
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
    lintWarningsJson: req("lint_warnings_json").default("[]"),
    claimOpsJson: text("claim_ops_json"),
    preflightSummaryJson: text("preflight_summary_json"),
    proposerUserId: text("proposer_user_id"),
    proposerEmail: text("proposer_email"),
    proposerKeyId: text("proposer_key_id"),
    proposerKind: req("proposer_kind"),
    reviewerUserId: text("reviewer_user_id"),
    reviewerEmail: text("reviewer_email"),
    reviewNote: text("review_note"),
    appliedCommitSha: text("applied_commit_sha"),
    ...ts(),
    reviewedAt: text("reviewed_at"),
  },
  (t) => [
    ix("idx_kb_proposals_kb_status_created").on(t.kbId, t.status, t.createdAt),
  ],
);

export const kbEmbeddings = sqliteTable(
  "kb_embeddings",
  {
    id: pk(),
    kbId: kbFk(),
    targetKind: req("target_kind"),
    targetId: req("target_id"),
    pagePath: req("page_path"),
    sectionAnchor: req("section_anchor"),
    model: req("model"),
    dimensions: integer("dimensions").notNull(),
    contentHash: req("content_hash"),
    vectorBlob: blob("vector_blob", { mode: "buffer" }).notNull(),
    updatedAt: req("updated_at"),
  },
  (t) => [
    ix("idx_kb_embeddings_kb_model").on(t.kbId, t.model),
    ix("idx_kb_embeddings_kb_page").on(t.kbId, t.pagePath),
  ],
);

export const kbFaqs = sqliteTable(
  "kb_faqs",
  {
    id: pk(),
    kbId: kbFk(),
    workspaceId: wsFk(),
    question: req("question"),
    similarQuestionsJson: req("similar_questions_json").default("[]"),
    answer: req("answer"),
    sourcePage: text("source_page"),
    tagsJson: req("tags_json").default("[]"),
    enabled: integer("enabled").notNull().default(1),
    hitCount: int0("hit_count"),
    createdBy: text("created_by"),
    ...ts(),
  },
  (t) => [ix("idx_kb_faqs_kb_enabled").on(t.kbId, t.enabled, t.updatedAt)],
);

export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: pk(),
    workspaceId: wsFk(),
    kbId: text("kb_id"),
    kind: req("kind"),
    model: text("model"),
    inputTokens: int0("input_tokens"),
    outputTokens: int0("output_tokens"),
    totalTokens: int0("total_tokens"),
    metadataJson: req("metadata_json").default("{}"),
    createdAt: req("created_at"),
  },
  (t) => [
    ix("idx_usage_events_ws_created").on(t.workspaceId, t.createdAt),
    ix("idx_usage_events_kb_created").on(t.kbId, t.createdAt),
  ],
);

export const sqliteSchema = {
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
  syncRunLogs,
  chatSessions,
  chatMessages,
  chatFeedback,
  kbProposals,
  kbEmbeddings,
  kbFaqs,
  usageEvents,
};
