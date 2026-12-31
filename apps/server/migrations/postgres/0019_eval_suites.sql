CREATE TABLE IF NOT EXISTS eval_suites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  dataset_version TEXT NOT NULL,
  generated_from_revision_sha TEXT NOT NULL,
  suite_json JSONB NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eval_suites_kb
  ON eval_suites(kb_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_eval_suites_ws_kb
  ON eval_suites(workspace_id, kb_id, created_at DESC);

ALTER TABLE scenario_evaluations
  ADD COLUMN IF NOT EXISTS suite_id TEXT REFERENCES eval_suites(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_scenario_evaluations_suite
  ON scenario_evaluations(suite_id)
  WHERE suite_id IS NOT NULL;

ALTER TABLE benchmark_runs
  ADD COLUMN IF NOT EXISTS suite_id TEXT REFERENCES eval_suites(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_benchmark_runs_suite
  ON benchmark_runs(suite_id)
  WHERE suite_id IS NOT NULL;

ALTER TABLE external_sync_connections
  ADD COLUMN IF NOT EXISTS auto_eval_suite_id TEXT REFERENCES eval_suites(id) ON DELETE RESTRICT;

ALTER TABLE sync_provisioning_operations
  ADD COLUMN IF NOT EXISTS eval_evaluation_run_id TEXT,
  ADD COLUMN IF NOT EXISTS eval_benchmark_run_id TEXT;
