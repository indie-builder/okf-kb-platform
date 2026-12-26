CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_key_id TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  request_id TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_ws_created
  ON audit_logs(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS compile_job_options (
  job_id TEXT PRIMARY KEY REFERENCES compile_jobs(id) ON DELETE CASCADE,
  options_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_compile_jobs_status_created
  ON compile_jobs(status, created_at ASC);
