import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  avatarUrl: text("avatar_url"),
  passwordHash: text("password_hash"),
  systemRole: text("system_role").notNull().default("user"),
  status: text("status").notNull().default("active"),
  lastLoginAt: text("last_login_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    clientType: text("client_type").notNull().default("web"),
    userAgent: text("user_agent"),
    ipAddress: text("ip_address"),
    expiresAt: text("expires_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_sessions_user_revoked").on(table.userId, table.revokedAt),
    index("idx_sessions_expires_at").on(table.expiresAt),
  ],
);

export const workspaceInvitations = sqliteTable(
  "workspace_invitations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    invitedByUserId: text("invited_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    expiresAt: text("expires_at").notNull(),
    acceptedAt: text("accepted_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_workspace_invitations_ws_email").on(
      table.workspaceId,
      table.email,
    ),
    index("idx_workspace_invitations_expires_at").on(table.expiresAt),
  ],
);

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    email: text("email").notNull(),
    name: text("name"),
    role: text("role").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_workspace_members_ws_user").on(
      table.workspaceId,
      table.userId,
    ),
    index("idx_workspace_members_user").on(table.userId),
  ],
);

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  role: text("role").notNull(),
  createdByUserId: text("created_by_user_id"),
  scopesJson: text("scopes_json"),
  allowedKbIdsJson: text("allowed_kb_ids_json"),
  isGlobalDevKey: integer("is_global_dev_key").notNull().default(0),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
  createdAt: text("created_at").notNull(),
});

export const knowledgeBases = sqliteTable(
  "knowledge_bases",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    mode: text("mode").notNull(),
    language: text("language").notNull(),
    storagePath: text("storage_path"),
    gitBranch: text("git_branch"),
    pageCount: integer("page_count").notNull().default(0),
    qaConfigJson: text("qa_config_json"),
    protectStablePages: integer("protect_stable_pages").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_knowledge_bases_ws_slug").on(
      table.workspaceId,
      table.slug,
    ),
  ],
);

export const dataSources = sqliteTable(
  "data_sources",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    name: text("name").notNull(),
    uri: text("uri"),
    status: text("status").notNull(),
    configJson: text("config_json").notNull(),
    contentHash: text("content_hash"),
    metadataJson: text("metadata_json").notNull(),
    lastSyncedAt: text("last_synced_at"),
    error: text("error"),
    externalConnectionId: text("external_connection_id"),
    externalUri: text("external_uri"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_data_sources_kb_sha256").on(table.kbId, table.contentHash),
    index("idx_data_sources_kb_ext_uri").on(table.kbId, table.externalUri),
    index("idx_data_sources_ext_conn").on(table.externalConnectionId),
  ],
);

export const sourceChunks = sqliteTable("source_chunks", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => dataSources.id, { onDelete: "cascade" }),
  kbId: text("kb_id")
    .notNull()
    .references(() => knowledgeBases.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  content: text("content").notNull(),
  metadataJson: text("metadata_json").notNull(),
});

export const compileJobs = sqliteTable(
  "compile_jobs",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    status: text("status").notNull(),
    progress: real("progress").notNull().default(0),
    totalPages: integer("total_pages"),
    completedPages: integer("completed_pages"),
    currentStep: text("current_step"),
    message: text("message"),
    error: text("error"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_compile_jobs_status_created").on(table.status, table.createdAt),
    index("idx_compile_jobs_kb_created").on(table.kbId, table.createdAt),
  ],
);

export const compileJobOptions = sqliteTable("compile_job_options", {
  jobId: text("job_id")
    .primaryKey()
    .references(() => compileJobs.id, { onDelete: "cascade" }),
  optionsJson: text("options_json").notNull().default("{}"),
});

export const kbRuns = sqliteTable("kb_runs", {
  id: text("id").primaryKey(),
  kbId: text("kb_id")
    .notNull()
    .references(() => knowledgeBases.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  mode: text("mode").notNull(),
  language: text("language").notNull(),
  status: text("status").notNull(),
  initialProvenanceJson: text("initial_provenance_json").notNull(),
  planJson: text("plan_json"),
  completedPagesJson: text("completed_pages_json").notNull(),
  summary: text("summary"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  finishedAt: text("finished_at"),
});

export const pageClaims = sqliteTable(
  "page_claims",
  {
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    page: text("page").notNull(),
    claimsJson: text("claims_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.kbId, table.page] })],
);

export const wikiSections = sqliteTable(
  "wiki_sections",
  {
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull(),
    page: text("page").notNull(),
    section: text("section").notNull(),
    ref: text("ref").notNull(),
    title: text("title").notNull(),
    heading: text("heading").notNull(),
    description: text("description").notNull(),
    identifiers: text("identifiers").notNull(),
    prose: text("prose").notNull(),
    sourcePathsJson: text("source_paths_json").notNull(),
    excerpt: text("excerpt").notNull(),
    contentHash: text("content_hash"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kbId, table.page, table.section] }),
    index("idx_wiki_sections_ws_kb").on(table.workspaceId, table.kbId),
    index("idx_wiki_sections_kb_hash").on(table.kbId, table.contentHash),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    actorEmail: text("actor_email"),
    authType: text("auth_type").notNull().default("api_key"),
    actorRole: text("actor_role").notNull(),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    requestId: text("request_id"),
    traceId: text("trace_id"),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_audit_logs_ws_created").on(table.workspaceId, table.createdAt),
    index("idx_audit_logs_trace_id").on(table.traceId),
    index("idx_audit_logs_ws_actor_user").on(
      table.workspaceId,
      table.actorUserId,
    ),
  ],
);

export const externalSyncConnections = sqliteTable(
  "external_sync_connections",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("active"),
    syncMode: text("sync_mode").notNull().default("incremental"),
    syncSchedule: text("sync_schedule"),
    autoCompile: integer("auto_compile").notNull().default(1),
    syncDeletions: integer("sync_deletions").notNull().default(0),
    encryptedConfig: text("encrypted_config").notNull(),
    lastSyncAt: text("last_sync_at"),
    lastSyncStatus: text("last_sync_status"),
    lastSyncCursorJson: text("last_sync_cursor_json"),
    lastSyncSummaryJson: text("last_sync_summary_json"),
    errorMessage: text("error_message"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_ext_sync_conn_kb").on(table.kbId, table.createdAt),
    index("idx_ext_sync_conn_sched").on(table.status, table.syncSchedule),
  ],
);

export const syncRunLogs = sqliteTable(
  "sync_run_logs",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => externalSyncConnections.id, { onDelete: "cascade" }),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    trigger: text("trigger").notNull(),
    syncMode: text("sync_mode").notNull(),
    itemsAdded: integer("items_added").notNull().default(0),
    itemsUpdated: integer("items_updated").notNull().default(0),
    itemsDeleted: integer("items_deleted").notNull().default(0),
    itemsSkipped: integer("items_skipped").notNull().default(0),
    compileJobId: text("compile_job_id"),
    driftIssueCount: integer("drift_issue_count").notNull().default(0),
    errorMessage: text("error_message"),
    traceId: text("trace_id"),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [
    index("idx_sync_run_logs_conn_started").on(
      table.connectionId,
      table.startedAt,
    ),
  ],
);

export const chatSessions = sqliteTable(
  "chat_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    title: text("title").notNull(),
    kbIdsJson: text("kb_ids_json").notNull().default("[]"),
    activeProfile: text("active_profile").notNull().default("cross-kb"),
    pinned: integer("pinned").notNull().default(0),
    shareToken: text("share_token").unique(),
    shareExpiresAt: text("share_expires_at"),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: text("last_message_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_chat_sessions_ws_pinned_last").on(
      table.workspaceId,
      table.pinned,
      table.lastMessageAt,
      table.updatedAt,
    ),
  ],
);

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    parentMessageId: text("parent_message_id"),
    role: text("role").notNull(),
    partsJson: text("parts_json").notNull().default("[]"),
    plainText: text("plain_text").notNull().default(""),
    mode: text("mode"),
    profileUsed: text("profile_used"),
    citationsJson: text("citations_json").notNull().default("[]"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: real("latency_ms"),
    ttftMs: real("ttft_ms"),
    aborted: integer("aborted").notNull().default(0),
    traceId: text("trace_id"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_chat_messages_session_created").on(
      table.sessionId,
      table.createdAt,
    ),
    index("idx_chat_messages_session_parent").on(
      table.sessionId,
      table.parentMessageId,
    ),
  ],
);

export const chatFeedback = sqliteTable(
  "chat_feedback",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    rating: text("rating").notNull(),
    tagsJson: text("tags_json").notNull().default("[]"),
    comment: text("comment"),
    targetKbId: text("target_kb_id"),
    targetPage: text("target_page"),
    governanceStatus: text("governance_status").notNull().default("open"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_chat_feedback_ws_created").on(
      table.workspaceId,
      table.createdAt,
    ),
    index("idx_chat_feedback_kb_status").on(
      table.targetKbId,
      table.governanceStatus,
    ),
    index("idx_chat_feedback_message").on(table.messageId),
  ],
);

export const kbProposals = sqliteTable(
  "kb_proposals",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    status: text("status").notNull().default("open"),
    baseVersionHash: text("base_version_hash"),
    proposedMarkdown: text("proposed_markdown").notNull(),
    diffText: text("diff_text").notNull().default(""),
    lintWarningsJson: text("lint_warnings_json").notNull().default("[]"),
    claimOpsJson: text("claim_ops_json"),
    preflightSummaryJson: text("preflight_summary_json"),
    proposerUserId: text("proposer_user_id"),
    proposerEmail: text("proposer_email"),
    proposerKeyId: text("proposer_key_id"),
    proposerKind: text("proposer_kind").notNull(),
    reviewerUserId: text("reviewer_user_id"),
    reviewerEmail: text("reviewer_email"),
    reviewNote: text("review_note"),
    appliedCommitSha: text("applied_commit_sha"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    reviewedAt: text("reviewed_at"),
  },
  (table) => [
    index("idx_kb_proposals_kb_status_created").on(
      table.kbId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const kbEmbeddings = sqliteTable(
  "kb_embeddings",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    pagePath: text("page_path").notNull(),
    sectionAnchor: text("section_anchor").notNull(),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    contentHash: text("content_hash").notNull(),
    vectorBlob: blob("vector_blob", { mode: "buffer" }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_kb_embeddings_kb_model").on(table.kbId, table.model),
    index("idx_kb_embeddings_kb_page").on(table.kbId, table.pagePath),
  ],
);

export const kbFaqs = sqliteTable(
  "kb_faqs",
  {
    id: text("id").primaryKey(),
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    similarQuestionsJson: text("similar_questions_json")
      .notNull()
      .default("[]"),
    answer: text("answer").notNull(),
    sourcePage: text("source_page"),
    tagsJson: text("tags_json").notNull().default("[]"),
    enabled: integer("enabled").notNull().default(1),
    hitCount: integer("hit_count").notNull().default(0),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_kb_faqs_kb_enabled").on(
      table.kbId,
      table.enabled,
      table.updatedAt,
    ),
  ],
);

export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kbId: text("kb_id"),
    kind: text("kind").notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_usage_events_ws_created").on(table.workspaceId, table.createdAt),
    index("idx_usage_events_kb_created").on(table.kbId, table.createdAt),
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
