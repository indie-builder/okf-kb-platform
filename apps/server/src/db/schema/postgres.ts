import {
  bigserial,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const bytea = customType<{
  data: Uint8Array;
  driverData: Buffer | Uint8Array | string;
}>({
  dataType() {
    return "bytea";
  },
  toDriver(value) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  },
  fromDriver(value) {
    if (value instanceof Uint8Array) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    if (typeof value === "string") {
      const hex = value.startsWith("\\x") ? value.slice(2) : value;
      const buf = Buffer.from(hex, "hex");
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    return new Uint8Array(0);
  },
});

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const users = pgTable("users", {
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

export const sessions = pgTable(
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

export const workspaceInvitations = pgTable(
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

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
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

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  role: text("role").notNull(),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  scopesJson: jsonb("scopes_json").$type<string[] | null>(),
  allowedKbIdsJson: jsonb("allowed_kb_ids_json").$type<string[] | null>(),
  isGlobalDevKey: boolean("is_global_dev_key").notNull().default(false),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
  createdAt: text("created_at").notNull(),
});

export const knowledgeBases = pgTable(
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
    qaConfigJson: jsonb("qa_config_json").$type<Record<
      string,
      unknown
    > | null>(),
    protectStablePages: boolean("protect_stable_pages")
      .notNull()
      .default(false),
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

export const dataSources = pgTable(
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
    configJson: jsonb("config_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    contentHash: text("content_hash"),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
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

export const sourceChunks = pgTable("source_chunks", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => dataSources.id, { onDelete: "cascade" }),
  kbId: text("kb_id")
    .notNull()
    .references(() => knowledgeBases.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  content: text("content").notNull(),
  metadataJson: jsonb("metadata_json")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
});

export const compileJobs = pgTable(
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
    progress: doublePrecision("progress").notNull().default(0),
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

export const compileJobOptions = pgTable("compile_job_options", {
  jobId: text("job_id")
    .primaryKey()
    .references(() => compileJobs.id, { onDelete: "cascade" }),
  optionsJson: jsonb("options_json")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
});

export const kbRuns = pgTable("kb_runs", {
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
  initialProvenanceJson: jsonb("initial_provenance_json")
    .$type<unknown[]>()
    .notNull()
    .default([]),
  planJson: jsonb("plan_json").$type<unknown>(),
  completedPagesJson: jsonb("completed_pages_json")
    .$type<string[]>()
    .notNull()
    .default([]),
  summary: text("summary"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  finishedAt: text("finished_at"),
});

export const pageClaims = pgTable(
  "page_claims",
  {
    kbId: text("kb_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    page: text("page").notNull(),
    claimsJson: jsonb("claims_json").$type<unknown>().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.kbId, table.page] })],
);

export const wikiSections = pgTable(
  "wiki_sections",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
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
    sourcePaths: jsonb("source_paths").$type<string[]>().notNull().default([]),
    excerpt: text("excerpt").notNull(),
    contentHash: text("content_hash"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_wiki_sections_kb_page_section").on(
      table.kbId,
      table.page,
      table.section,
    ),
    index("idx_wiki_sections_ws_kb").on(table.workspaceId, table.kbId),
    index("idx_wiki_sections_kb_page").on(table.kbId, table.page),
    index("idx_wiki_sections_kb_hash").on(table.kbId, table.contentHash),
  ],
);

export const auditLogs = pgTable(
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
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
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

export const externalSyncConnections = pgTable(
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
    autoCompile: boolean("auto_compile").notNull().default(true),
    syncDeletions: boolean("sync_deletions").notNull().default(false),
    encryptedConfig: text("encrypted_config").notNull(),
    lastSyncAt: text("last_sync_at"),
    lastSyncStatus: text("last_sync_status"),
    lastSyncCursorJson: jsonb("last_sync_cursor_json").$type<
      Record<string, unknown>
    >(),
    lastSyncSummaryJson: jsonb("last_sync_summary_json").$type<
      Record<string, unknown>
    >(),
    errorMessage: text("error_message"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_ext_sync_conn_kb").on(table.kbId, table.createdAt),
    index("idx_ext_sync_conn_sched").on(table.status, table.syncSchedule),
  ],
);

export const syncRunLogs = pgTable(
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

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorKeyId: text("actor_key_id"),
    actorUserId: text("actor_user_id"),
    title: text("title").notNull(),
    kbIdsJson: jsonb("kb_ids_json").$type<string[]>().notNull().default([]),
    activeProfile: text("active_profile").notNull().default("cross-kb"),
    pinned: boolean("pinned").notNull().default(false),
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

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    parentMessageId: text("parent_message_id"),
    role: text("role").notNull(),
    partsJson: jsonb("parts_json")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    plainText: text("plain_text").notNull().default(""),
    mode: text("mode"),
    profileUsed: text("profile_used"),
    citationsJson: jsonb("citations_json")
      .$type<unknown[]>()
      .notNull()
      .default([]),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: doublePrecision("latency_ms"),
    ttftMs: doublePrecision("ttft_ms"),
    aborted: boolean("aborted").notNull().default(false),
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

export const chatFeedback = pgTable(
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
    tagsJson: jsonb("tags_json").$type<string[]>().notNull().default([]),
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

export const kbProposals = pgTable(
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
    lintWarningsJson: jsonb("lint_warnings_json")
      .$type<unknown[]>()
      .notNull()
      .default([]),
    claimOpsJson: jsonb("claim_ops_json").$type<unknown[] | null>(),
    preflightSummaryJson: jsonb("preflight_summary_json").$type<Record<
      string,
      unknown
    > | null>(),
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

export const kbEmbeddings = pgTable(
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
    vectorBlob: bytea("vector_blob").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_kb_embeddings_kb_model").on(table.kbId, table.model),
    index("idx_kb_embeddings_kb_page").on(table.kbId, table.pagePath),
  ],
);

export const kbFaqs = pgTable(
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
    enabled: boolean("enabled").notNull().default(true),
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

export const usageEvents = pgTable(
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
  syncRunLogs,
  chatSessions,
  chatMessages,
  chatFeedback,
  kbProposals,
  kbEmbeddings,
  kbFaqs,
  usageEvents,
};
