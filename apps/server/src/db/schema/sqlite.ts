import {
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

export const workspaceMembers = sqliteTable("workspace_members", {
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
});

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  role: text("role").notNull(),
  scopesJson: text("scopes_json"),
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
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_data_sources_kb_sha256").on(table.kbId, table.contentHash),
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

export const sectionEmbeddings = sqliteTable(
  "section_embeddings",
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
    embeddingJson: text("embedding_json"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kbId, table.page, table.section] }),
    index("idx_section_embeddings_ws_kb").on(table.workspaceId, table.kbId),
    index("idx_section_embeddings_kb_hash").on(table.kbId, table.contentHash),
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
  ],
);

export const sqliteSchema = {
  workspaces,
  workspaceMembers,
  apiKeys,
  knowledgeBases,
  dataSources,
  sourceChunks,
  compileJobs,
  compileJobOptions,
  kbRuns,
  pageClaims,
  sectionEmbeddings,
  auditLogs,
};
