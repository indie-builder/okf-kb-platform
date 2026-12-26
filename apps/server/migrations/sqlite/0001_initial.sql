CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  scopes_json TEXT,
  is_global_dev_key INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_bases (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  mode TEXT NOT NULL,
  language TEXT NOT NULL,
  storage_path TEXT,
  git_branch TEXT,
  page_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, slug)
);

CREATE TABLE IF NOT EXISTS data_sources (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  uri TEXT,
  status TEXT NOT NULL,
  config_json TEXT NOT NULL,
  content_hash TEXT,
  metadata_json TEXT NOT NULL,
  last_synced_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_chunks (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  metadata_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS compile_jobs (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  total_pages INTEGER,
  completed_pages INTEGER,
  current_step TEXT,
  message TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kb_runs (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  language TEXT NOT NULL,
  status TEXT NOT NULL,
  initial_provenance_json TEXT NOT NULL,
  plan_json TEXT,
  completed_pages_json TEXT NOT NULL,
  summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS page_claims (
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  page TEXT NOT NULL,
  claims_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, page)
);

CREATE TABLE IF NOT EXISTS section_embeddings (
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  section TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  heading TEXT NOT NULL,
  description TEXT NOT NULL,
  identifiers TEXT NOT NULL,
  prose TEXT NOT NULL,
  source_paths_json TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  embedding_json TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, page, section)
);

CREATE INDEX IF NOT EXISTS idx_section_embeddings_ws_kb
  ON section_embeddings(workspace_id, kb_id);

CREATE VIRTUAL TABLE IF NOT EXISTS sections_fts USING fts5(
  kb_id UNINDEXED,
  workspace_id UNINDEXED,
  page UNINDEXED,
  section UNINDEXED,
  ref UNINDEXED,
  title,
  heading,
  description,
  identifiers,
  prose,
  source_paths UNINDEXED,
  excerpt UNINDEXED,
  tokenize='porter unicode61'
);
