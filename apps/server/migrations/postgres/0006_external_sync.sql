ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS external_connection_id TEXT;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS external_uri TEXT;

CREATE INDEX IF NOT EXISTS idx_data_sources_kb_ext_uri
  ON data_sources(kb_id, external_uri);

CREATE INDEX IF NOT EXISTS idx_data_sources_ext_conn
  ON data_sources(external_connection_id);

CREATE TABLE IF NOT EXISTS external_sync_connections (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  sync_mode TEXT NOT NULL DEFAULT 'incremental',
  sync_schedule TEXT,
  auto_compile BOOLEAN NOT NULL DEFAULT TRUE,
  sync_deletions BOOLEAN NOT NULL DEFAULT FALSE,
  encrypted_config TEXT NOT NULL,
  last_sync_at TEXT,
  last_sync_status TEXT,
  last_sync_cursor_json JSONB,
  last_sync_summary_json JSONB,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ext_sync_conn_kb
  ON external_sync_connections(kb_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ext_sync_conn_sched
  ON external_sync_connections(status, sync_schedule);

CREATE TABLE IF NOT EXISTS sync_run_logs (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES external_sync_connections(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  trigger TEXT NOT NULL,
  sync_mode TEXT NOT NULL,
  items_added INTEGER NOT NULL DEFAULT 0,
  items_updated INTEGER NOT NULL DEFAULT 0,
  items_deleted INTEGER NOT NULL DEFAULT 0,
  items_skipped INTEGER NOT NULL DEFAULT 0,
  compile_job_id TEXT,
  drift_issue_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  trace_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_run_logs_conn_started
  ON sync_run_logs(connection_id, started_at DESC);
