ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS source_identity_key TEXT;
ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS auto_generate_scenarios BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS pending_resync BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS pending_resync_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS needs_compile BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE external_sync_connections ADD COLUMN IF NOT EXISTS needs_reconcile BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ext_sync_conn_ws_identity
  ON external_sync_connections (workspace_id, source_identity_key)
  WHERE source_identity_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS sync_provisioning_operations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES external_sync_connections(id) ON DELETE CASCADE,
  source_identity_key TEXT NOT NULL,
  connector_type TEXT NOT NULL,
  status TEXT NOT NULL,
  reused_kb BOOLEAN NOT NULL DEFAULT FALSE,
  reused_connection BOOLEAN NOT NULL DEFAULT FALSE,
  sync_run_id TEXT,
  compile_job_id TEXT,
  evaluated_revision_sha TEXT,
  generated_domain_count INTEGER NOT NULL DEFAULT 0,
  generated_scenario_count INTEGER NOT NULL DEFAULT 0,
  proposal_count INTEGER NOT NULL DEFAULT 0,
  stages_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  trace_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_prov_ops_ws_created
  ON sync_provisioning_operations (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_prov_ops_conn_created
  ON sync_provisioning_operations (connection_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_prov_ops_kb_created
  ON sync_provisioning_operations (kb_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_prov_ops_compile_job
  ON sync_provisioning_operations (compile_job_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_prov_ops_active_conn
  ON sync_provisioning_operations (connection_id)
  WHERE status IN ('queued', 'syncing', 'compiling', 'generating_scenarios');
